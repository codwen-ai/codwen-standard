// The `codwen` CLI. Dependency-free argument parsing; every heavy module is imported lazily so
// `codwen check` starts in a few milliseconds.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { loadCatalog, validateCatalog } from './catalog.mjs';
import { loadProject, deriveProfiles, STANDARD_FILENAME } from './manifest.mjs';
import { runStandard } from './run.mjs';
import { renderHuman, renderJson, renderMarkdown, renderVerdict } from './report.mjs';
import { mergeBaseline, tightenBaseline, writeBaseline, resolvedFailures, newFailures } from './ratchet.mjs';

const HELP = `
codwen — the Codwen Standard runner (advisory by default)

  codwen check                 report what this project is missing (warn only)
      --json                   machine-readable report (agents, dashboards)
      --md                     markdown report (a PR comment)
      --quiet                  one-line verdict
      --deep                   also run script + live-probe checks
      --changed [--base REF]   only facets the changed files can affect
      --facet <id>             restrict to one or more facets (repeatable)
      --level core|recommended|advanced
      --all                    include facets that do not apply to this project
      --strict                 treat warnings as failures (CI only)
      --all                    include facets that do not apply to this project
      --update-baseline        record current failures as the ratchet baseline
      --write-baseline         store the bare list of current failures (and report resolved ones)
      --report <file>          write the JSON report to a file

  codwen facets [--json]       list every facet in the catalog
  codwen explain <facet>       a facet in full: checks, why, fix, docs, scaffold
  codwen validate              validate the catalog and this project's document
  codwen init [--write]        print (or write) a ${STANDARD_FILENAME} for this project
  codwen apply [--facet id] [--write]   scaffold the files a missing check needs
  codwen issues [--dry-run [--duplicates]] [--sync] [--settle-ms N]
                               open/refresh one GitHub issue per missing facet (--dry-run only
                               previews and --duplicates also reads back the markers filed twice;
                               --sync also closes the issues whose facet passes now; --settle-ms
                               pauses before the first create when the issue list replica has not
                               caught up yet, default 8000 ms, 0 disables)
  codwen publish [--yes] [--access public] [--skip-tests] [--repo owner/name] [--via-ci]
                               release this package: the whole pre-flight runs against a clean EXPORT
                               of HEAD (tests, catalog validation, the tarball/bin gate, a secret
                               scan, and the version must not be published yet), then npm publish,
                               the tag, the GitHub release and a shasum check. A dry run by default;
                               --yes performs it.
                               --via-ci stops after pushing the tag: the repo's Publish workflow owns
                               the npm publish (through trusted publishing), the registry check and
                               the GitHub release. Use it on a machine with no npm identity for the
                               package; the tag is the trigger, and the run is not finished until
                               that workflow is green.
  codwen fleet --repos <dir> [--repos <dir> ...] [--json] [--md] [--html] [--catalog-health] [--push [url]]
                               one verdict per repository, in one document: the counts and the missing
                               facets, worst severity first. --md renders a table (a job summary or a
                                static page), --json the machine form a dashboard reads, and --html a
                                self-contained page (no external request) for people. --push POSTs the
                                same document to the fleet panel (default
                                https://ai.codai.ro/v1/standard/push) and reports on stderr; the key
                                comes from --token or CODAI_API_KEY.
                                 --catalog-health adds the catalogue's own dead-probe audit as one reserved
                                  __catalog__ row, so a panel can show the catalogue's health beside the
                                  fleet's. Opt-in: it is a second scan over the same roots.
  codwen perf [--json] [--update] [--strict]
                               gate/hook timings vs baseline (--update records, --strict fails on a regression)
  codwen dead-probes --repos <dir> [--repos <dir> ...] [--repos-file <file>] [--min-roots <n>]
                     [--fail-on dead,dead-text,unproven] [--history <file>] [--record] [--deep] [--json]
    audits the catalogue itself against REAL repositories. A file-exists glob or a text-match regex that
    matches nothing anywhere can never be satisfied, so it files a finding no fix can close (DEAD /
    DEAD-TEXT). A manifest check (dep-present, script-present) is reported as UNADOPTED instead, since a
    name is not a pattern that can be wrong - except a NEAR-MISS, the same tokens in another order.
    Refuses fewer than --min-roots repositories (default 2): one repository cannot tell "dead everywhere"
    from "absent here". --deep removes the scan caps, the only way to settle an UNPROVEN text check.
    --history dates a dead check ("since <date>") and --record writes today's record to that file.
    Exit 1 when a class listed in --fail-on has entries (default dead,dead-text); 2 = refused/bad input.
  codwen drift --repos <dir> [--repos <dir> ...] [--repos-file <file>] [--json] [--md]
    which repositories are BEHIND the current template/shim. A generated file is a copy of a template
    (scripts/codwen.mjs, scripts/<track|handoff|memory>.mjs, scripts/check-ledger.mjs,
    scripts/verify-provenance.mjs) and codwen.standard.json pins the catalog version a repo onboarded
    against. Every repo is listed with a behind/current verdict; exit 1 when any repo is behind. --md
    renders a table, --json the machine form.
  codwen rename <census|plan|apply|gate|lint|regen> [--manifest f] [--id id] [--root dir] [--write]
                               rename/rebrand as code: ONE manifest describes the rename, and census ->
                               plan -> apply -> regen -> gate all read it. census classifies every hit
                               (display / ident / record / generated); apply rewrites ONLY display;
                               lint names the files a blind replace would corrupt; gate ratchets the
                               remaining offenders. Never hand-grep.
  codwen track|handoff|memory <cmd> ...
                               the append-only ledger. One command records one record, regenerates the
                               CSV/Markdown views and commits exactly those paths. Commands: init add set
                               note close reopen drop claim release list show view check status.
                               'init' writes .agentq/ledgers.json, the .gitattributes union rule and
                               scripts/<kind>.mjs. Several agents append without a lock: git merges the
                               log with union, the fold is deterministic, a retry is a no-op.
  codwen mcp                   run the MCP server on stdio (agents)
  codwen version | help
`;

function parseArgs(argv) {
  const opts = { _: [], facet: [], profile: [], surface: [], repos: [] };
  const takesValue = new Set([
    'root',
    'base',
    'facet',
    'min-roots',
    'repos',
    'repos-file',
    'fail-on',
    'history',
    'level',
    'profile',
    'surface',
    'report',
    'catalog',
    'repo',
    'label-min',
    'push',
    'token',
    'ledger',
    'id',
    'keep',
    'ttl',
    'by',
    'evidence',
    'reason',
    'key',
    'out',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) {
        push(opts, key, a.slice(eq + 1));
      } else if (takesValue.has(key)) {
        push(opts, key, argv[++i]);
      } else {
        opts[camel(key)] = true;
      }
    } else {
      opts._.push(a);
    }
  }
  return opts;
}
function push(o, key, value) {
  // `repos` accumulates like the other list flags, so `--repos a --repos b` collects both instead of
  // silently keeping only the last one.
  if (key === 'facet' || key === 'profile' || key === 'surface' || key === 'repos') o[key].push(value);
  else o[camel(key)] = value;
}
function camel(k) {
  return k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function gitChangedFiles(root, base) {
  const files = new Set();
  const run = (args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  };
  const status = run(['status', '--porcelain']);
  for (const line of status.split('\n')) {
    if (!line.trim()) continue;
    files.add(line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
  }
  const diffArgs = base ? ['diff', '--name-only', `${base}...HEAD`] : ['diff', '--name-only', 'HEAD'];
  for (const line of run(diffArgs).split('\n')) if (line.trim()) files.add(line.trim());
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

export async function main(argv) {
  const opts = parseArgs(argv);
  const command = opts._[0] ?? 'check';
  const root = resolve(opts.root ?? process.cwd());
  const catalogDir = opts.catalog ? resolve(opts.catalog) : undefined;

  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(`${HELP}\n`);
      return;

    case 'version':
      process.stdout.write(`@codwen/standard ${pkgVersion()}\n`);
      return;

    case 'track':
    case 'handoff':
    case 'memory': {
      const { runLedgerCommand } = await import('./track.mjs');
      process.exitCode = runLedgerCommand(command, argv.slice(argv.indexOf(command) + 1), { root });
      return;
    }

    case 'decision': {
      const { runLedgerCommand } = await import('./track.mjs');
      process.exitCode = runLedgerCommand('decision', argv.slice(argv.indexOf('decision') + 1), { root });
      return;
    }

    case 'compact': {
      const { compactLedger } = await import('./compact.mjs');
      const { loadRegistry, findLedger } = await import('./ledger.mjs');
      const reg = loadRegistry(root);
      const sel = typeof opts.ledger === 'string' ? opts.ledger : null;
      const targets = sel ? [findLedger(reg, sel)].filter(Boolean) : reg.ledgers;
      if (!targets.length) {
        process.stderr.write('codwen compact: no ledger found (run `codwen track init`)\n');
        process.exitCode = 2;
        return;
      }
      for (const l of targets) {
        const r = compactLedger(root, l, { keepLastN: Number(opts.keep ?? 0) });
        process.stdout.write(`${l.id}: ${r.recordsBefore} -> ${r.recordsAfter} record(s), equalFolds=${r.equalFolds}\n`);
      }
      return;
    }

    case 'task': {
      const { claimTask, nextTask, releaseTask, blockTask, doneTask, taskState } = await import('./task.mjs');
      const { loadRegistry, findLedger } = await import('./ledger.mjs');
      const sub = opts._[1] ?? 'list';
      const reg = loadRegistry(root);
      const l =
        findLedger(reg, typeof opts.ledger === 'string' ? opts.ledger : null) || reg.ledgers.find((x) => x.kind === 'tracker');
      if (!l) {
        process.stderr.write('codwen task: no tracker ledger found\n');
        process.exitCode = 2;
        return;
      }
      const by = typeof opts.by === 'string' ? opts.by : process.env.AGENTQ_SESSION || 'self';
      const regenViews = async () => {
        const { readLedger, fold, writeViewFiles, ledgerFile } = await import('./ledger.mjs');
        writeViewFiles(root, l, fold(readLedger(ledgerFile(root, l)).records).items);
      };
      if (sub === 'claim') {
        const r = claimTask(root, l, opts.id, { by, ttlMs: Number(opts.ttl) || undefined });
        if (!r.claimed) {
          process.stdout.write(`not claimed (${r.reason})\n`);
          process.exitCode = 1;
        } else {
          await regenViews();
          process.stdout.write(`claimed ${opts.id} by ${by}\n`);
        }
        return;
      }
      if (sub === 'next') {
        const it = nextTask(root, l, { by });
        if (!it) {
          process.stdout.write('no ready task\n');
          process.exitCode = 3;
        } else {
          await regenViews();
          process.stdout.write(`next: ${it.key} ${it.title ?? ''}\n`);
        }
        return;
      }
      if (sub === 'release') {
        releaseTask(root, l, opts.id, { by });
        await regenViews();
        process.stdout.write(`released ${opts.id}\n`);
        return;
      }
      if (sub === 'block') {
        blockTask(root, l, opts.id, typeof opts.reason === 'string' ? opts.reason : '');
        await regenViews();
        process.stdout.write(`blocked ${opts.id}\n`);
        return;
      }
      if (sub === 'done') {
        doneTask(root, l, opts.id, typeof opts.evidence === 'string' ? opts.evidence : '');
        await regenViews();
        process.stdout.write(`done ${opts.id}\n`);
        return;
      }
      process.stdout.write(`${JSON.stringify(taskState(root, l), null, 2)}\n`);
      return;
    }

    case 'doctor': {
      const { scanFleet, readIndex, renderDoctor, doctorExitCode } = await import('./doctor.mjs');
      const roots = opts._.slice(1);
      const rep = roots.length ? scanFleet(roots) : readIndex();
      process.stdout.write(`${opts.md ? renderDoctor(rep, { md: true }) : renderDoctor(rep)}\n`);
      process.exitCode = doctorExitCode(rep);
      return;
    }

    case 'sign': {
      const fs = await import('node:fs');
      const { generateKeypair, signLedger, verifyLedger } = await import('./sign.mjs');
      const { loadRegistry, findLedger } = await import('./ledger.mjs');
      const sub = opts._[1];
      if (sub === 'keygen') {
        const out = typeof opts.out === 'string' ? opts.out : 'codwen-key.json';
        fs.writeFileSync(resolve(out), `${JSON.stringify(generateKeypair(), null, 2)}\n`, 'utf8');
        process.stdout.write(`keypair written to ${out}\n`);
        return;
      }
      const reg = loadRegistry(root);
      const l = findLedger(reg, typeof opts.ledger === 'string' ? opts.ledger : null) || reg.ledgers[0];
      if (!l || typeof opts.key !== 'string') {
        process.stderr.write('codwen sign: need a ledger and --key <file> (keygen writes one)\n');
        process.exitCode = 2;
        return;
      }
      const key = JSON.parse(fs.readFileSync(resolve(opts.key), 'utf8'));
      if (sub === 'sign') {
        const r = signLedger(root, l, { privateKey: key.privateKey, by: opts.by });
        process.stdout.write(`signed ${r && r.signed !== undefined ? r.signed : JSON.stringify(r)} record(s)\n`);
        return;
      }
      if (sub === 'verify') {
        const r = verifyLedger(root, l, key.publicKey);
        process.stdout.write(`records=${r.records} signed=${r.signed} valid=${r.valid} invalid=${(r.invalid || []).length}\n`);
        process.exitCode = (r.invalid || []).length ? 1 : 0;
        return;
      }
      process.stderr.write('codwen sign: use keygen | sign | verify\n');
      process.exitCode = 2;
      return;
    }

    case 'sync': {
      const { syncLedger } = await import('./github-sync.mjs');
      const { loadRegistry, findLedger } = await import('./ledger.mjs');
      const reg = loadRegistry(root);
      const l = findLedger(reg, typeof opts.ledger === 'string' ? opts.ledger : null) || reg.ledgers[0];
      if (!l) {
        process.stderr.write('codwen sync: no ledger found\n');
        process.exitCode = 2;
        return;
      }
      const r = await syncLedger(root, l, { repo: opts.repo, dryRun: Boolean(opts.dryRun) });
      process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
      return;
    }

    case 'import': {
      const { runLedgerCommand } = await import('./track.mjs');
      process.exitCode = runLedgerCommand('track', ['import', ...argv.slice(argv.indexOf('import') + 1)], { root });
      return;
    }

    case 'facets': {
      const catalog = loadCatalog(catalogDir);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(catalog.facets, null, 2)}\n`);
        return;
      }
      const byCat = new Map();
      for (const f of catalog.facets) {
        const list = byCat.get(f.__category) ?? [];
        list.push(f);
        byCat.set(f.__category, list);
      }
      process.stdout.write(`Codwen Standard catalog v${catalog.manifest.catalogVersion} - ${catalog.facets.length} facets\n\n`);
      for (const [cat, list] of [...byCat].sort()) {
        process.stdout.write(`  ${cat}\n`);
        for (const f of list) {
          process.stdout.write(`    ${f.id.padEnd(34)} ${String(f.level ?? 'recommended').padEnd(12)} ${f.checks.length} check(s)  ${f.title ?? ''}\n`);
        }
      }
      return;
    }

    case 'explain': {
      const id = opts._[1];
      const catalog = loadCatalog(catalogDir);
      const facet = id ? catalog.byId.get(id) : null;
      if (!facet) {
        process.stderr.write(`unknown facet ${JSON.stringify(id ?? '')}\n`);
        for (const f of catalog.facets) process.stderr.write(`  ${f.id}\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(facet, null, 2)}\n`);
        return;
      }
      const lines = [
        `${facet.id} - ${facet.title}`,
        `level ${facet.level ?? 'recommended'} | severity ${facet.severity ?? 'medium'} | applies to ${(facet.appliesTo?.kinds ?? ['*']).join('/')} | surfaces ${(facet.appliesTo?.surfaces ?? ['*']).join('/')}`,
        '',
        facet.summary,
        facet.why ? `\nWhy: ${facet.why}` : '',
        '',
        'Checks:',
      ];
      for (const c of facet.checks) {
        lines.push(`  * ${c.id} [${c.level ?? facet.level ?? 'recommended'}] (${c.type})`);
        lines.push(`      missing -> ${c.message}`);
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
        for (const d of facet.docs) lines.push(`  ${d.title}${d.url ? ` - ${d.url}` : ''}${d.path ? ` - ${d.path}` : ''}`);
      }
      if (facet.scaffold?.length) {
        lines.push('', 'Scaffold:');
        for (const s of facet.scaffold) lines.push(`  codwen apply --facet ${facet.id}   # writes ${s.to}`);
      }
      process.stdout.write(`${lines.filter((l) => l !== undefined).join('\n')}\n`);
      return;
    }

    case 'validate': {
      const catalog = loadCatalog(catalogDir);
      const res = validateCatalog(catalog);
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const problems = [...res.errors, ...project.errors];
      for (const id of new Set(Object.keys(project.standard.facets ?? {}))) {
        if (!catalog.byId.has(id)) problems.push(`${STANDARD_FILENAME}: unknown facet ${id}`);
      }
      for (const id of project.standard.off ?? []) if (!catalog.byId.has(id)) problems.push(`${STANDARD_FILENAME}: off names unknown facet ${id}`);
      if (problems.length) {
        for (const p of problems) process.stderr.write(`  ERROR ${p}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`OK: catalog ok (${catalog.facets.length} facets, ${Object.keys(catalog.profiles).length} profiles); project document ok\n`);
      return;
    }

    case 'init': {
      const catalog = loadCatalog(catalogDir);
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const doc = {
        $schema: 'https://standard.codwen.com/schema/codwen.standard.json',
        standard: `^${catalog.manifest.catalogVersion}`,
        profiles: project.profiles,
        surfaces: project.surfaces,
        facets: {},
        off: [],
        attestations: {},
        reporters: { issues: { enabled: false } },
      };
      const text = `${JSON.stringify(doc, null, 2)}\n`;
      const target = join(root, STANDARD_FILENAME);
      if (opts.write) {
        if (existsSync(target)) {
          process.stderr.write(`${STANDARD_FILENAME} already exists — refusing to overwrite\n`);
          process.exitCode = 1;
          return;
        }
        writeFileSync(target, text, 'utf8');
        process.stdout.write(`wrote ${target}\n`);
      } else {
        process.stdout.write(text);
      }
      return;
    }

    case 'apply': {
      const { applyScaffold } = await import('./scaffold.mjs');
      const catalog = loadCatalog(catalogDir);
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const report = await runStandard({
        root,
        project,
        catalog,
        deep: false,
        level: opts.level,
        facets: opts.facet,
        runCommand: makeRunCommand(root),
        expandUrl: makeExpandUrl(project),
      });
      const res = applyScaffold({ root, catalog, project, report, facets: opts.facet, dryRun: !opts.write });
      process.stdout.write(
        `${res.created.length} file(s) ${opts.write ? 'written' : '(dry-run)'}, ${res.skipped.length} skipped\n` +
          res.created.map((f) => `  + ${f}`).join('\n') +
          (res.skipped.length ? `\n${res.skipped.map((f) => `  · ${f}`).join('\n')}` : '') +
          '\n',
      );
      return;
    }

    case 'issues': {
      const { emitIssues } = await import('./issues.mjs');
      const catalog = loadCatalog(catalogDir);
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const report = await runStandard({
        root,
        project,
        catalog,
        deep: Boolean(opts.deep),
        level: opts.level,
        facets: opts.facet,
        runCommand: makeRunCommand(root),
        expandUrl: makeExpandUrl(project),
      });
      const res = emitIssues(report, {
        dryRun: Boolean(opts.dryRun),
        repo: opts.repo ?? project.gitRemote,
        labels: (project.standard.reporters?.issues?.labels ?? []).concat(opts.facet ?? []),
        minSeverity: opts.labelMin ?? project.standard.reporters?.issues?.minSeverity ?? 'low',
        settleMs: opts.settleMs,
        duplicates: Boolean(opts.duplicates),
        sync: Boolean(opts.sync),
      });
      process.stdout.write(`${res.dryRun ? '(dry-run) ' : ''}${res.created.length} issue(s) to open/refresh\n`);
      for (const i of res.created) process.stdout.write(`  • ${i.title}\n`);
      for (const s of res.skipped) process.stdout.write(`  · skipped: ${s}\n`);
      for (const d of res.duplicates ?? []) {
        process.stdout.write(`  ! ${d.facet} is filed ${d.numbers.length}x: ${d.numbers.map((n) => `#${n}`).join(', ')}\n`);
      }
      for (const c of res.closed ?? []) {
        process.stdout.write(`  × closed duplicate #${c.number} (kept #${c.kept}) for ${c.facet}\n`);
      }
      for (const r of res.resolved ?? []) {
        process.stdout.write(`  ✓ closed resolved #${r.number} (${r.facet} passes now)\n`);
      }
      for (const e of res.errors ?? []) process.stderr.write(`codwen issues: ${e.facet}: ${e.error}\n`);
      // Silence here once cost a diagnosis round: emitIssues returns `created: []` with an error when
      // it has no repository, so "0 issue(s)" read as "nothing to report" while nothing was attempted.
      // A per-facet failure no longer aborts the run, so it is reported per facet above.
      if (!res.ok) {
        if (res.error) process.stderr.write(`codwen issues: ${res.error}\n`);
        process.exitCode = 1;
      }
      return;
    }

    case 'publish': {
      const { runPublish } = await import('./publish.mjs');
      const res = runPublish({
        root,
        dryRun: !opts.yes,
        access: opts.access,
        skipTests: Boolean(opts.skipTests),
        repo: opts.repo,
        viaCi: Boolean(opts.viaCi),
        log: (m) => process.stdout.write(`${m}\n`),
      });
      for (const s of res.steps) {
        const mark = s.status === 'ok' ? '✓' : s.status === 'failed' ? '✗' : '·';
        process.stdout.write(`  ${mark} ${s.step}${s.detail ? ` - ${s.detail}` : ''}\n`);
      }
      process.stdout.write(`${res.ok ? 'publish: ready' : 'publish: blocked'}\n`);
      if (!res.ok) process.exitCode = 1;
      return;
    }

    case 'fleet': {
      const { buildPushPayload, collectFleet, pushFleet, renderFleetHtml, renderFleetMd } = await import('./fleet.mjs');
      const roots = (opts.repos ?? []).map((r) => resolve(r));
      if (!roots.length) {
        process.stderr.write('codwen fleet: pass at least one --repos <dir>\n');
        process.exitCode = 2;
        return;
      }
      const fleet = await collectFleet({
        roots,
        deep: Boolean(opts.deep),
        level: opts.level,
        facets: opts.facet,
        log: (m) => process.stderr.write(`${m}\n`),
      });
      // A fleet report is for a machine first: `--json` is the default so a missing flag cannot make a
      // dashboard parse a Markdown table.
      if (opts.html) process.stdout.write(renderFleetHtml(fleet));
      else if (opts.md && !opts.json) process.stdout.write(renderFleetMd(fleet));
      else process.stdout.write(`${JSON.stringify(fleet, null, 2)}\n`);
      // The push is the LAST step and reports on stderr, so `--html > page.html --push` still writes a
      // clean document while the operator sees whether the panel was fed.
      // `--catalog-health` adds the catalogue's own audit as one reserved row. It is opt-in because it is
      // a second scan over the same roots, and a refusal (fewer than two repositories) is REPORTED and the
      // push goes ahead without the row - rather than sending a number that was never measured.
      let catalogHealth = null;
      if (opts.catalogHealth) {
        const { auditDeadProbes } = await import('./dead-probes.mjs');
        const audit = await auditDeadProbes({ catalog: loadCatalog(catalogDir), roots });
        if (audit.refused) {
          process.stderr.write('codwen fleet: --catalog-health needs at least 2 repositories; no row was sent\n');
        } else {
          catalogHealth = audit;
        }
      }
      if (opts.push) {
        const token = opts.token ?? process.env.CODAI_API_KEY ?? process.env.CODWEN_API_KEY ?? '';
        const result = await pushFleet(buildPushPayload(fleet, { catalogHealth }), {
          url: opts.push === true ? undefined : opts.push,
          token,
        });
        // What broke since the previous push goes on stderr next to the counts: the operator is looking
        // at a terminal, and a regression that is only visible in the panel is one nobody reads today.
        const regressions = Array.isArray(result.regressions) ? result.regressions : [];
        process.stderr.write(
          `codwen fleet: pushed ${fleet.repos.length} verdict(s) - ${result.repos ?? '?'} stored, ${result.removed ?? 0} removed${regressions.length ? `, ${regressions.length} with new failures` : ''}\n`,
        );
        for (const r of regressions) {
          const facets = (r.facets ?? []).map((f) => `${f.facet} (${f.severity})`).join(', ');
          process.stderr.write(`codwen fleet: BROKE ${r.repo}: ${facets}\n`);
        }
      }
      return;
    }

    case 'dead-probes': {
      const { auditDeadProbes, readHistory, recordHistory, renderDeadProbes } = await import('./dead-probes.mjs');
      const roots = (opts.repos ?? []).map((r) => resolve(r));
      if (opts.reposFile) {
        const file = resolve(opts.reposFile);
        let text;
        try {
          text = readFileSync(file, 'utf8');
        } catch (error) {
          process.stderr.write(`codwen dead-probes: cannot read --repos-file ${file}: ${error.message}\n`);
          process.exitCode = 2;
          return;
        }
        // Relative entries resolve against the FILE, so the list can live anywhere and still describe
        // the fleet; `#` starts a comment and a blank line is ignored.
        for (const line of text.split(/\r?\n/)) {
          const entry = line.replace(/#.*$/, '').trim();
          if (entry) roots.push(resolve(dirname(file), entry));
        }
      }
      if (!roots.length) {
        process.stderr.write('codwen dead-probes: pass at least one --repos <dir> (or --repos-file <file>)\n');
        process.exitCode = 2;
        return;
      }
      const minRoots = opts.minRoots === undefined ? undefined : Number(opts.minRoots);
      if (minRoots !== undefined && !Number.isInteger(minRoots)) {
        process.stderr.write(`codwen dead-probes: --min-roots must be a whole number, got ${opts.minRoots}\n`);
        process.exitCode = 2;
        return;
      }
      const classes = String(opts.failOn ?? 'dead,dead-text').split(',').map((s) => s.trim()).filter(Boolean);
      const known = new Set(['dead', 'dead-text', 'unproven']);
      const unknown = classes.filter((c) => !known.has(c));
      if (unknown.length) {
        process.stderr.write(`codwen dead-probes: --fail-on takes ${[...known].join(',')}; got ${unknown.join(',')}\n`);
        process.exitCode = 2;
        return;
      }
      const catalog = loadCatalog(catalogDir);
      const historyPath = opts.history ? resolve(opts.history) : null;
      const audit = await auditDeadProbes({
        catalog,
        roots,
        minRoots,
        deep: Boolean(opts.deep),
        history: historyPath ? readHistory(historyPath) : [],
      });
      if (opts.json) process.stdout.write(`${JSON.stringify(audit, null, 2)}\n`);
      else process.stdout.write(renderDeadProbes(audit));
      if (audit.refused) {
        process.exitCode = 2;
        return;
      }
      if (opts.record) {
        if (!historyPath) {
          process.stderr.write('codwen dead-probes: --record needs --history <file>\n');
          process.exitCode = 2;
          return;
        }
        writeFileSync(historyPath, `${JSON.stringify(recordHistory(audit, readHistory(historyPath)), null, 2)}\n`);
      }
      const counts = {
        dead: (audit.dead ?? []).length,
        'dead-text': (audit.deadText ?? []).length,
        unproven: (audit.inconclusiveText ?? []).length,
      };
      if (classes.some((c) => counts[c] > 0)) process.exitCode = 1;
      return;
    }

    case 'drift': {
      const { collectDrift, renderDrift, renderDriftMd, driftExitCode } = await import('./drift.mjs');
      const roots = (opts.repos ?? []).map((r) => resolve(r));
      if (opts.reposFile) {
        const file = resolve(opts.reposFile);
        let text;
        try {
          text = readFileSync(file, 'utf8');
        } catch (error) {
          process.stderr.write(`codwen drift: cannot read --repos-file ${file}: ${error.message}\n`);
          process.exitCode = 2;
          return;
        }
        // Relative entries resolve against the FILE, `#` starts a comment and a blank line is ignored -
        // the same convention `codwen dead-probes` uses, so one list file describes the fleet for both.
        for (const line of text.split(/\r?\n/)) {
          const entry = line.replace(/#.*$/, '').trim();
          if (entry) roots.push(resolve(dirname(file), entry));
        }
      }
      if (!roots.length) {
        process.stderr.write('codwen drift: pass at least one --repos <dir> (or --repos-file <file>)\n');
        process.exitCode = 2;
        return;
      }
      const report = collectDrift({ roots, catalog: loadCatalog(catalogDir) });
      if (opts.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      else if (opts.md) process.stdout.write(renderDriftMd(report));
      else process.stdout.write(renderDrift(report));
      process.exitCode = driftExitCode(report);
      return;
    }

    case 'perf': {
      const { runPerf, renderPerf, mergePerfBaseline, writePerfBaseline } = await import('./perf.mjs');
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const report = runPerf({ root, project });
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(renderPerf(report));
      }
      if (opts.update) {
        const next = mergePerfBaseline(project.standard, report.gates.map((g) => ({ name: g.name, seconds: g.seconds })));
        if (!project.standardPath) {
          process.stderr.write('codwen perf: no codwen.standard.json found to record a baseline\n');
          process.exitCode = 1;
          return;
        }
        writePerfBaseline(project.standardPath, next, { dryRun: false });
        process.stdout.write(`baseline updated (${report.gates.length} gate(s)) in ${STANDARD_FILENAME}\n`);
      }
      if (opts.strict && report.regressions.length) process.exitCode = 1;
      return;
    }

    case 'rename': {
      const { runRenameCommand } = await import('./rename/index.mjs');
      const idx = argv.indexOf('rename');
      process.exitCode = runRenameCommand(argv.slice(idx + 1), { root });
      return;
    }

    case 'mcp': {
      const { runMcpServer } = await import('./mcp.mjs');
      await runMcpServer({ catalogDir, root });
      return;
    }

    case 'check':
    default: {
      const catalog = loadCatalog(catalogDir);
      const project = loadProject({ root, profiles: opts.profile, surfaces: opts.surface });
      const changed = opts.changed ? gitChangedFiles(root, opts.base && opts.base !== true ? opts.base : undefined) : undefined;
      const report = await runStandard({
        root,
        project,
        catalog,
        deep: Boolean(opts.deep),
        strict: Boolean(opts.strict),
        all: Boolean(opts.all),
        level: opts.level,
        facets: opts.facet?.length ? opts.facet : undefined,
        changedFiles: changed,
        runCommand: makeRunCommand(root),
        expandUrl: makeExpandUrl(project),
      });

      if (opts.updateBaseline || opts.writeBaseline) {
        const mode = opts.writeBaseline ? tightenBaseline : mergeBaseline;
        const next = mode(report, project.standard.baseline ?? {});
        const resolved = opts.writeBaseline ? resolvedFailures(report, project.standard.baseline ?? {}) : [];
        const out = writeBaseline(project.standardPath, next, { dryRun: !opts.write });
        if (!out.ok) process.stderr.write(`baseline: ${out.reason}\n`);
        else {
          if (resolved.length) process.stdout.write(`resolved (can be dropped): ${resolved.map((r) => `${r.facet}.${r.check}`).join(', ')}\n`);
          process.stdout.write(`baseline updated${opts.write ? '' : ' (dry-run)'} with ${Object.values(next).reduce((n, v) => n + v.length, 0)} check(s)\n`);
        }
      }

      const text = opts.json
        ? `${renderJson(report)}\n`
        : opts.md
          ? `${renderMarkdown(report)}\n`
          : opts.quiet
            ? `${renderVerdict(report)}\n`
            : `${renderHuman(report, { verbose: Boolean(opts.verbose) })}\n`;
      if (opts.timing) {
        const slow = [...report.facets].sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0)).slice(0, 8);
        process.stdout.write(
          `timing: total ${report.durationMs}ms (walk ${report.walkMs}ms over ${report.files} files) across ${report.facets.length} facet(s)\n`,
        );
        for (const f of slow) process.stdout.write(`  ${String(f.ms ?? 0).padStart(5)}ms  ${f.id}\n`);
      }
      if (opts.report) writeFileSync(resolve(opts.report), `${renderJson(report)}\n`, 'utf8');
      process.stdout.write(text);

      // The exit code is driven only by blocking findings, which exist only under an explicit
      // `enforce: error`/`new` or `--strict`. Warn-only runs always exit 0.
      process.exitCode = report.summary.blocking > 0 ? 1 : 0;
      return;
    }
  }
}

function pkgVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}
