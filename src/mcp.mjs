// The MCP server: exposes the standard to an agent over a JSON-RPC 2.0 stdio transport.
//
// Two entry points, and their split is the point of this file:
//   createMcpHandler()  - a pure request -> response mapper, no IO, so a test can drive it directly
//   runMcpServer()      - the stdio loop around it (newline-delimited JSON, one object per line)
//
// The server is deliberately tolerant: a malformed line becomes a JSON-RPC parse error and the loop
// keeps going; a tool that throws becomes `isError: true` in a normal result, never a transport
// error. An agent that sends one bad message must not lose the session.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { loadCatalog } from './catalog.mjs';
import { loadProject } from './manifest.mjs';
import { runStandard } from './run.mjs';
import { renderHuman, renderVerdict } from './report.mjs';

export const SERVER_NAME = 'codwen-standard';
export const PROTOCOL_VERSION = '2025-03-26';

/** The five tools, each with a JSON-Schema `inputSchema` (objects only; no positional arguments). */
const TOOLS = [
  {
    name: 'standard_list_facets',
    description: 'List every facet in the Codwen Standard catalog: id, level, category and check count.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'standard_explain',
    description: 'Explain one facet in full: its checks with message/fix/docs, why, agent guidance, scaffold and docs.',
    inputSchema: {
      type: 'object',
      properties: { facet: { type: 'string', description: 'facet id, for example observability.health' } },
      required: ['facet'],
      additionalProperties: false,
    },
  },
  {
    name: 'standard_check',
    description: 'Run the standard against a repository and report the missing facets with their fixes.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'repository root (defaults to the server root)' },
        deep: { type: 'boolean', description: 'also run script and live-probe checks' },
        changed: { type: 'boolean', description: 'only the facets the changed files can affect' },
        level: { type: 'string', enum: ['core', 'recommended', 'advanced', 'all'] },
        facet: { type: 'array', items: { type: 'string' }, description: 'restrict to these facet ids' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'standard_fix_tips',
    description: 'Only the failing checks of one facet, one fix line per check.',
    inputSchema: {
      type: 'object',
      properties: { facet: { type: 'string', description: 'facet id, for example observability.health' } },
      required: ['facet'],
      additionalProperties: false,
    },
  },
  {
    name: 'standard_perf',
    description:
      'Gate/hook timing report for a repository: the resolved hook surfaces (staged-scoped? parallel?) and each gate wall time against its recorded baseline, with any regression named.',
    inputSchema: {
      type: 'object',
      properties: { root: { type: 'string', description: 'repository root (defaults to the server root)' } },
      additionalProperties: false,
    },
  },
  {
    name: 'codwen_track',
    description:
      'The Codwen Ledger: record, read and validate append-only tracker/handoff/memory state. A write appends ONE record, regenerates the CSV/Markdown views and commits exactly those paths (never pushes). Actions: list, show, check, add, set, note, close, drop, claim.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'show', 'check', 'add', 'set', 'note', 'close', 'drop', 'claim'] },
        kind: { type: 'string', enum: ['track', 'handoff', 'memory'], description: 'tracker / handoff / memory ledger (default track)' },
        ledger: { type: 'string', description: 'ledger id (default: the one ledger of that kind)' },
        id: { type: 'string', description: 'item key (required for show/set/close/claim and for track add)' },
        title: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in-progress', 'blocked', 'review', 'done', 'dropped', 'deferred'] },
        group: { type: 'string' },
        owner: { type: 'string' },
        note: { type: 'string' },
        root: { type: 'string', description: 'repository root (defaults to the server root)' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

function pkgVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

/** A tool result. `isError` is omitted when false, so a happy path carries no extra field. */
function textResult(text, isError = false) {
  const content = [{ type: 'text', text }];
  return isError ? { content, isError: true } : { content };
}

/** The `initialize` result. Echo the client's protocol version when it named one; else offer ours. */
function initializeResult(params) {
  const requested = params && typeof params === 'object' && typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
  return {
    protocolVersion: requested ?? PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: SERVER_NAME, version: pkgVersion() },
  };
}

/** null when the arguments are acceptable; otherwise a one-line reason (mapped to -32602). */
function validateToolArgs(name, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  if (name === 'standard_explain' || name === 'standard_fix_tips') {
    if (typeof args.facet !== 'string' || !args.facet) return '"facet" must be a non-empty string';
  }
  if (name === 'standard_check') {
    if (args.root !== undefined && typeof args.root !== 'string') return '"root" must be a string';
    if (args.deep !== undefined && typeof args.deep !== 'boolean') return '"deep" must be a boolean';
    if (args.changed !== undefined && typeof args.changed !== 'boolean') return '"changed" must be a boolean';
    if (args.level !== undefined && typeof args.level !== 'string') return '"level" must be a string';
    if (args.facet !== undefined && (!Array.isArray(args.facet) || args.facet.some((f) => typeof f !== 'string'))) {
      return '"facet" must be an array of strings';
    }
  }
  if (name === 'standard_perf') {
    if (args.root !== undefined && typeof args.root !== 'string') return '"root" must be a string';
  }
  return null;
}

function listFacets(catalog) {
  const lines = [`${catalog.facets.length} facets (catalog v${catalog.manifest.catalogVersion})`];
  for (const f of catalog.facets) {
    lines.push(`${f.id}  [${f.level ?? 'recommended'}]  ${f.__category}  ${f.checks.length} check(s)  ${f.title ?? ''}`);
  }
  return lines.join('\n');
}

/** A facet in full, as text. The CLI prints the same shape to a terminal. */
function explainFacet(facet) {
  const lines = [
    `${facet.id} - ${facet.title}`,
    `level ${facet.level ?? 'recommended'} | severity ${facet.severity ?? 'medium'} | applies to ${(facet.appliesTo?.kinds ?? ['*']).join('/')} | surfaces ${(facet.appliesTo?.surfaces ?? ['*']).join('/')}`,
    '',
    facet.summary ?? '',
  ];
  if (facet.why) lines.push('', `Why: ${facet.why}`);
  lines.push('', 'Checks:');
  for (const c of facet.checks ?? []) {
    lines.push(`  * ${c.id} [${c.level ?? facet.level ?? 'recommended'}] (${c.type})`);
    if (c.message) lines.push(`      missing -> ${c.message}`);
    if (c.fix) lines.push(`      fix     -> ${c.fix}`);
    if (c.docs) lines.push(`      docs    -> ${c.docs}`);
  }
  if (facet.agent) {
    lines.push('', 'Agent:');
    if (facet.agent.skill) lines.push(`  skill: ${facet.agent.skill}`);
    if (facet.agent.instruction) lines.push(`  ${facet.agent.instruction}`);
    if (facet.agent.recipe) lines.push(`  recipe: ${facet.agent.recipe}`);
  }
  if (facet.docs?.length) {
    lines.push('', 'Docs:');
    for (const d of facet.docs) lines.push(`  ${[d.title, d.url, d.path].filter(Boolean).join(' - ')}`);
  }
  if (facet.scaffold?.length) {
    lines.push('', 'Scaffold:');
    for (const s of facet.scaffold) lines.push(`  codwen apply --facet ${facet.id}   # writes ${s.to ?? s.id ?? ''}`);
  }
  return lines.join('\n');
}

/** The changed files of a repo, best-effort and without failing when git is absent. */
function changedFiles(root) {
  const run = (args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  };
  const files = new Set();
  for (const line of run(['status', '--porcelain']).split('\n')) {
    if (line.trim()) files.add(line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
  }
  for (const line of run(['diff', '--name-only', 'HEAD']).split('\n')) if (line.trim()) files.add(line.trim());
  return [...files].filter(Boolean);
}

function makeRunCommand(root) {
  return (cmd, { timeoutMs = 120000 } = {}) => {
    const res = spawnSync(cmd, { shell: true, cwd: root, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
    return { code: res.status ?? (res.error ? 1 : 0), tail: out.split('\n').slice(-6).join('\n') };
  };
}

function makeExpandUrl(project) {
  const envs = project.project?.environments ?? [];
  const baseUrl = envs.find((e) => e.url)?.url ?? null;
  return (url) => {
    if (!url) return url;
    if (/^https?:\/\//.test(url)) return url;
    if (!baseUrl) return null;
    return new URL(url, baseUrl).toString();
  };
}

async function runStandardAt(toolCtx, root, extra) {
  const project = loadProject({ root });
  return runStandard({
    root,
    project,
    catalog: toolCtx.catalog,
    runCommand: makeRunCommand(root),
    expandUrl: makeExpandUrl(project),
    ...extra,
  });
}

async function toolCheck(toolCtx, args) {
  const root = resolve(args.root ?? toolCtx.root);
  const report = await runStandardAt(toolCtx, root, {
    deep: Boolean(args.deep),
    level: args.level,
    facets: Array.isArray(args.facet) && args.facet.length ? args.facet : undefined,
    changedFiles: args.changed ? changedFiles(root) : undefined,
  });
  return textResult(`${renderVerdict(report)}\n\n${renderHuman(report)}`);
}

async function toolFixTips(toolCtx, args) {
  if (!toolCtx.catalog.byId.has(args.facet)) return textResult(`unknown facet ${JSON.stringify(args.facet)}`, true);
  const report = await runStandardAt(toolCtx, toolCtx.root, { facets: [args.facet] });
  const facet = report.facets.find((f) => f.id === args.facet);
  if (!facet) return textResult(`facet ${args.facet} did not run for ${toolCtx.root} (not in the resolved profile)`, true);
  const failing = facet.checks.filter((c) => c.status === 'fail');
  if (!failing.length) return textResult(`${args.facet}: no failing checks`);
  return textResult(failing.map((c) => `${c.id}: ${c.fix ?? '(no fix recorded)'}`).join('\n'));
}

async function dispatchTool(name, args, toolCtx) {
  switch (name) {
    case 'standard_list_facets':
      return textResult(listFacets(toolCtx.catalog));
    case 'standard_explain': {
      const facet = toolCtx.catalog.byId.get(args.facet);
      return facet ? textResult(explainFacet(facet)) : textResult(`unknown facet ${JSON.stringify(args.facet)}`, true);
    }
    case 'standard_check':
      return toolCheck(toolCtx, args);
    case 'standard_fix_tips':
      return toolFixTips(toolCtx, args);
    case 'standard_perf': {
      const { runPerf, renderPerf } = await import('./perf.mjs');
      const root = resolve(args.root ?? toolCtx.root);
      return textResult(renderPerf(runPerf({ root, project: loadProject({ root }) })));
    }
    case 'codwen_track': {
      const { runLedgerCommand } = await import('./track.mjs');
      const kind = args.kind || 'track';
      const map = { list: 'list', show: 'show', check: 'check', add: 'add', set: 'set', note: 'note', close: 'close', drop: 'drop', claim: 'claim' };
      const cmd = map[args.action];
      if (!cmd) return textResult(`codwen_track: unknown action ${JSON.stringify(args.action)}`, true);
      const argv = [cmd];
      if (args.ledger) argv.push('--tracker', String(args.ledger));
      // Forward only the fields the chosen action reads: the ledger CLI rejects an
      // unknown flag now, so a field the action cannot use must not be sent.
      const FIELDS = {
        list: ['status'],
        show: ['id'],
        check: [],
        add: ['id', 'title', 'status', 'group', 'owner', 'note'],
        set: ['id', 'title', 'status', 'group', 'owner', 'note'],
        note: ['id', 'note'],
        close: ['id'],
        drop: ['id'],
        claim: ['id'],
      };
      for (const k of FIELDS[cmd] ?? []) if (args[k]) argv.push(`--${k}`, String(args[k]));
      argv.push('--no-push');
      // The ledger CLI prints; in an MCP stdio server that would corrupt the protocol, so capture it.
      const buf = [];
      const so = process.stdout.write.bind(process.stdout);
      const se = process.stderr.write.bind(process.stderr);
      process.stdout.write = (c) => {
        buf.push(typeof c === 'string' ? c : Buffer.from(c).toString());
        return true;
      };
      process.stderr.write = (c) => {
        buf.push(typeof c === 'string' ? c : Buffer.from(c).toString());
        return true;
      };
      let code = 0;
      try {
        code = runLedgerCommand(kind, argv, { root: resolve(args.root ?? toolCtx.root) });
      } finally {
        process.stdout.write = so;
        process.stderr.write = se;
      }
      return textResult(buf.join('').trim() || `(exit ${code})`, code !== 0);
    }
    default:
      return textResult(`unknown tool ${JSON.stringify(name)}`, true);
  }
}

/**
 * Build the pure mapper. No IO happens here, so a test drives it with plain objects.
 * @param {{catalogDir?: string, root?: string}} [opts]
 * @returns {(request: object, ctx?: object) => Promise<object|null>}
 */
export function createMcpHandler({ catalogDir, root } = {}) {
  const baseRoot = resolve(root ?? process.cwd());
  let catalog = null;
  const getCatalog = () => (catalog ??= loadCatalog(catalogDir));

  return async function handle(request, ctx = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } };
    }
    const id = request.id ?? null;
    const isNotification = request.id === undefined || request.id === null;
    const respond = (payload) => (isNotification ? null : { jsonrpc: '2.0', id, ...payload });
    const ok = (result) => respond({ result });
    const err = (code, message) => respond({ error: { code, message } });

    const method = request.method;
    if (method === 'notifications/initialized') return null;
    if (typeof method !== 'string') return err(-32600, 'invalid request');

    switch (method) {
      case 'initialize':
        return ok(initializeResult(request.params));
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        const params = request.params;
        if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
          return err(-32602, 'invalid params: tools/call requires a "name" string');
        }
        if (!TOOLS.some((t) => t.name === params.name)) return err(-32602, `unknown tool ${JSON.stringify(params.name)}`);
        const args = params.arguments ?? {};
        const problem = validateToolArgs(params.name, args);
        if (problem) return err(-32602, `invalid params: ${problem}`);
        const toolCtx = { root: resolve(ctx.root ?? baseRoot), catalog: getCatalog(), catalogDir };
        let content;
        try {
          content = await dispatchTool(params.name, args, toolCtx);
        } catch (error) {
          content = textResult(`tool ${params.name} failed: ${String(error?.message ?? error)}`, true);
        }
        return ok(content);
      }
      default:
        return err(-32601, 'method not found');
    }
  };
}

/** Write one response as a single line of JSON — never pretty-printed, one object per line. */
function writeMessage(response) {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

/**
 * Serve the standard over stdio until stdin ends. Malformed lines are answered with a JSON-RPC error
 * and the loop continues; notifications produce no output.
 * @param {{catalogDir?: string, root?: string}} [opts]
 */
export async function runMcpServer({ catalogDir, root } = {}) {
  const handle = createMcpHandler({ catalogDir, root });
  const ctx = {};

  const processLine = async (line) => {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
      return;
    }
    let response;
    try {
      response = await handle(request, ctx);
    } catch (error) {
      response = { jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32603, message: String(error?.message ?? error) } };
    }
    if (response) writeMessage(response);
  };

  process.stdin.setEncoding('utf8');
  let buffer = '';
  for await (const chunk of process.stdin) {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) await processLine(line);
    }
  }
  const tail = buffer.trim();
  if (tail) await processLine(tail);
}
