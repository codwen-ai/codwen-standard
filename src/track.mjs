// track.mjs - the `codwen track` / `codwen handoff` / `codwen memory` command
// surface over the ledger engine. No dependencies; the whole point is that an
// agent records state with ONE command that appends one line, regenerates the
// views and commits exactly those paths - so nobody edits a shared file in place.
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { applyImport } from './import.mjs';
import { homedir } from 'node:os';
import {
    LEDGER_VERSION,
    REGISTRY_PATH,
    LEDGER_EXT,
    STATUS,
    ulid,
    makeRecord,
    readLedger,
    fold,
    renderViews,
    loadRegistry,
    findLedger,
    ledgerFile,
    appendRecord,
    writeViewFiles,
    commitPaths,
    ensureGitattributesUnion,
    checkLedger,
} from './ledger.mjs';

const KINDS = { track: 'tracker', handoff: 'handoff', memory: 'memory', decision: 'decision' };

// ---- tiny flag parser (same shape the rest of the CLI uses) ------------------
function parseFlags(argv) {
    const flags = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--')) {
            const eq = a.indexOf('=');
            if (eq !== -1) flags[a.slice(2, eq)] = a.slice(eq + 1);
            else {
                const key = a.slice(2);
                const next = argv[i + 1];
                if (next === undefined || next.startsWith('--')) flags[key] = true;
                else {
                    flags[key] = next;
                    i++;
                }
            }
        } else flags._.push(a);
    }
    return flags;
}
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : Array.isArray(v) ? v : []);

function writer(flags) {
    return flags.by || process.env.AGENTQ_SESSION || process.env.CODWEN_AGENT || `${process.env.USER || process.env.USERNAME || 'user'}@${process.env.COMPUTERNAME || process.env.HOSTNAME || 'host'}`;
}

// fields carried straight from a flag into the record's `set`
function setFromFlags(flags) {
    const set = {};
    for (const f of ['title', 'group', 'status', 'owner', 'priority', 'evidence', 'category', 'decision']) {
        if (typeof flags[f] === 'string') set[f] = flags[f];
    }
    if (flags.paths) set.paths = list(flags.paths);
    if (flags.deps) set.deps = list(flags.deps);
    return set;
}

function need(flags, name, cmd) {
    if (!flags[name] || flags[name] === true) throw new Error(`codwen ${cmd}: missing --${name}`);
    return flags[name];
}

// ---- flag validation --------------------------------------------------------
// A flag the parser collected but no command read used to vanish: `track set --id
// X --notes "..."` exited 0, appended a record, and the prose was written nowhere.
// So an unknown flag is now an error that names the flag, the command and what
// that command accepts. The allowlists are derived from what the code above READS,
// not from docs/ledger.md: the docs still show --as/--commit/--push/--kind, which
// no command consumes, so those are tolerated to keep a documented call working.
const GLOBAL_FLAGS = ['help', 'json', 'no-commit', 'no-push', 'why', 'tracker', 'ledger', 'by', 'apply', 'dry-run', 'as', 'kind', 'commit', 'push'];

// set/note/close/reopen/drop/claim/release all run cmdMutate, so they share one
// allowlist (every field setFromFlags or cmdMutate reads). add also reads
// --note/--body, because the same cmdAdd serves the handoff and memory kinds.
const MUTATE_FLAGS = ['id', 'title', 'group', 'status', 'owner', 'priority', 'evidence', 'category', 'decision', 'paths', 'deps', 'note'];

const COMMAND_FLAGS = {
    init: ['path', 'view'],
    add: [...MUTATE_FLAGS, 'body'],
    set: MUTATE_FLAGS,
    note: MUTATE_FLAGS,
    close: MUTATE_FLAGS,
    reopen: MUTATE_FLAGS,
    drop: MUTATE_FLAGS,
    claim: MUTATE_FLAGS,
    release: MUTATE_FLAGS,
    list: ['status'],
    show: ['id'],
    view: [],
    check: [],
    import: [],
    status: [],
};

// The near-miss that cost two rounds: `--notes` (plural) is not a flag, and the
// prose belongs in --evidence (what the folded tracker renders) or in --note (the
// append-only free text). A couple of other obvious aliases are named too.
const FLAG_HINTS = {
    notes: "there is no '--notes': prose the tracker renders goes in --evidence \"...\"; free text appended to the item's notes is --note \"...\" (singular)",
    assignee: 'use --owner "<agent>"',
    epic: 'use --group "<G>"',
    description: 'use --title "..."',
    comment: 'use --note "..."',
};

function flagList(flags) {
    return flags.map((f) => `--${f}`).sort().join(' ');
}

// Reject a flag the command does not read. `_` holds positionals and `''` is the
// key the parser gives a bare `--`; neither is a flag, so neither is validated.
function validateFlags(kind, cmd, flags) {
    const extra = COMMAND_FLAGS[cmd];
    if (!extra) return; // an unknown command is reported by the switch in runLedgerCommand, not here
    const allowed = [...GLOBAL_FLAGS, ...extra];
    const known = new Set(allowed);
    const unknown = Object.keys(flags).filter((k) => k !== '_' && k !== '' && !known.has(k));
    if (!unknown.length) return;
    const lines = [`unknown flag ${unknown.map((f) => `--${f}`).join(', ')} for '${cmd}'`, `  '${cmd}' accepts: ${flagList(allowed)}`];
    for (const f of unknown) if (FLAG_HINTS[f]) lines.push(`  --${f}: ${FLAG_HINTS[f]}`);
    void kind;
    throw new Error(lines.join('\n'));
}

function ledgerHelp(kind) {
    return [
        `codwen ${kind} - the append-only ledger (one command appends one record)`,
        '',
        `  codwen ${kind} init  [--ledger <id>] [--path <file>] [--view csv,md]`,
        `  codwen ${kind} add   --id <ITEM> --title "..." [--note "..."] [--group G] [--status S] [--owner O] [--priority P] [--evidence "..."] [--paths a,b] [--deps x,y]`,
        `  codwen ${kind} set   --id <ITEM> [--title T] [--status S] [--owner O] [--group G] [--priority P] [--evidence "..."] [--category C] [--decision D] [--paths a,b] [--deps x,y] [--note "..."] [--why "..."]`,
        `  codwen ${kind} note  --id <ITEM> --note "..." [--why "..."]`,
        `  codwen ${kind} close|reopen|drop --id <ITEM> [--evidence "..."]`,
        `  codwen ${kind} claim|release   --id <ITEM> [--by <agent>]`,
        `  codwen ${kind} list  [--status S] [--json]`,
        `  codwen ${kind} show  --id <ITEM>`,
        `  codwen ${kind} view  [--tracker <id>] [--no-commit]`,
        `  codwen ${kind} check [--tracker <id>] [--json]`,
        '',
        '  A write appends one record, regenerates the CSV/Markdown views and commits exactly those',
        '  paths; --no-commit / --no-push change that and --tracker picks the ledger. An UNKNOWN FLAG is',
        `  an error, never a silent no-op: '${kind} set --id X --notes "..."' fails loudly and points at`,
        '  --evidence, where the prose a tracker renders belongs.',
    ].join('\n');
}

// ---- shared: write records + views + commit ---------------------------------
function commitMessage(kind, op, key, ledger) {
    return `chore(${kind}): ${op} ${key} (${ledger.id})`;
}

function persist(root, ledger, kind, paths, message, flags) {
    const viewPaths = writeViewFiles(root, ledger, fold(readLedger(ledgerFile(root, ledger)).records).items);
    const doCommit = flags['no-commit'] ? false : true;
    const doPush = flags['no-push'] ? false : true;
    if (!doCommit) return { viewPaths, committed: false };
    const all = [ledger.path, ...(ledger.views || []).map((v) => v.path)];
    const res = commitPaths(root, all, message, { push: doPush });
    return { viewPaths, ...res };
}

function report(result, key) {
    if (result.skipped) {
        console.log(`no-op: ${result.reason}`);
        return;
    }
    if (result.committed === false) console.log(`recorded ${key} (view regenerated; not committed)`);
    else if (result.pushed) console.log(`recorded ${key}; committed ${result.sha} and pushed`);
    else console.log(`recorded ${key}; committed ${result.sha} (push skipped: ${result.reason || 'off'})`);
}

// ---- init -------------------------------------------------------------------
function cmdInit(root, kind, flags) {
    const regPath = join(root, REGISTRY_PATH);
    const reg = existsSync(regPath) ? loadRegistry(root) : { $schema: 'https://codwen.com/schemas/ledger.schema.json', version: LEDGER_VERSION, ledgers: [] };
    const id = typeof flags.ledger === 'string' ? flags.ledger : basename(resolve(root)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'main';
    const existing = findLedger(reg, id);
    if (existing) {
        // Already declared: still (re)write the generated files, so an existing
        // repo picks up a new shim or checker without touching its registry.
        const attr = ensureGitattributesUnion(root);
        const shim = writeShim(root, kind);
        const checker = writeChecker(root);
        const fullShim = writeFullShim(root);
        const pi = ensurePrettierIgnore(root, existing);
        console.log(`ledger '${id}' already declared; shims refreshed`);
        console.log(`  shim: ${shim}  full: ${fullShim}  checker: ${checker}`);
        console.log(`  union rule: ${attr.added ? 'added' : 'present'} (.gitattributes)`);
        console.log(`  prettierignore: ${pi.added} view(s) added`);
        return 0;
    }
    const path = typeof flags.path === 'string' ? flags.path : join('docs', `${id.toUpperCase()}.ledger.jsonl`).replace(/\\/g, '/');
    const viewFormats = flags.view ? list(flags.view) : ['csv', 'md'];
    const views = viewFormats.map((f) => ({ format: f, path: path.replace(LEDGER_EXT, f === 'md' ? '.md' : '.csv') }));
    reg.ledgers.push({ id, kind: KINDS[kind] || kind, path, views });
    mkdirSync(dirname(regPath), { recursive: true });
    writeFileSync(regPath, `${JSON.stringify(reg, null, 2)}\n`, 'utf8');
    const lfile = join(root, path);
    mkdirSync(dirname(lfile), { recursive: true });
    if (!existsSync(lfile)) writeFileSync(lfile, '', 'utf8');
    writeViewFiles(root, reg.ledgers[reg.ledgers.length - 1], []);
    const attr = ensureGitattributesUnion(root);
    const shim = writeShim(root, kind);
    const checker = writeChecker(root);
    const fullShim = writeFullShim(root);
    const pi = ensurePrettierIgnore(root, reg.ledgers[reg.ledgers.length - 1]);
    console.log(`ledger '${id}' -> ${path}`);
    console.log(`  registry: ${REGISTRY_PATH}`);
    console.log(`  union rule: ${attr.added ? 'added' : 'present'} (.gitattributes)`);
    console.log(`  shim: ${shim}`);
    console.log(`  full shim: ${fullShim}`);
    console.log(`  checker: ${checker}`);
    console.log(`  prettierignore: ${pi.added} view(s) added`);
    console.log(`  pre-commit (add where the repo runs its hooks): node ${checker}`);
    console.log(`  record with: node scripts/${kind}.mjs add --tracker ${id} --id <ITEM> --title "..."`);
    return 0;
}

// The generated CSV/Markdown views are a deterministic FOLD of the ledger. The
// Markdown is emitted ALREADY prettier-formatted (renderMarkdown pads every cell),
// so a repo's pre-commit prettier now leaves it untouched and the committed view
// keeps matching a fresh fold. The ignore below stays as a belt-and-suspenders so
// no formatter can ever rewrite a generated file - init appends the view paths to
// `.prettierignore` (idempotent).
function ensurePrettierIgnore(root, ledger) {
    const file = join(root, '.prettierignore');
    const views = (ledger.views || []).map((v) => v.path);
    if (!views.length) return { added: 0 };
    const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const have = new Set(existing.split('\n').map((l) => l.trim()));
    const add = views.filter((v) => !have.has(v));
    if (!add.length) return { added: 0 };
    const body = `${existing.replace(/\n*$/, '')}${existing ? '\n' : ''}# generated ledger views - do not let a formatter rewrite a fold\n${add.join('\n')}\n`;
    writeFileSync(file, body, 'utf8');
    return { added: add.length };
}

function writeShim(root, kind) {
    const dir = join(root, 'scripts');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${kind}.mjs`);
    const body = SHIM.replaceAll('__KIND__', kind);
    writeFileSync(file, body, 'utf8');
    return `scripts/${kind}.mjs`;
}

// The ledger gate, generated into every repo that adopts a ledger. It runs the
// fold check and exits non-zero when a generated view was hand-edited or a record
// is malformed. Wiring it into a pre-commit is the repo's choice (hook dirs are
// not committed), so init only writes it and prints the one line to add.
function writeChecker(root) {
        const dir = join(root, 'scripts');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'check-ledger.mjs'), CHECKER, 'utf8');
        return 'scripts/check-ledger.mjs';
}

// The FULL CLI shim: forward every subcommand, not just this kind. Copied from the
// package template so the two never drift.
function writeFullShim(root) {
    const dir = join(root, 'scripts');
    mkdirSync(dir, { recursive: true });
    try {
        const src = readFileSync(new URL('../templates/scripts/codwen.mjs', import.meta.url), 'utf8');
        writeFileSync(join(dir, 'codwen.mjs'), src, 'utf8');
    } catch {
        // A checkout without templates (rare) simply gets no full shim.
    }
    return 'scripts/codwen.mjs';
}

const CHECKER = `#!/usr/bin/env node
// Codwen ledger gate - fails when a generated CSV/MD view was hand-edited or a
// record is malformed. Generated by 'codwen track init'. Run it from a repo
// pre-commit:   node scripts/check-ledger.mjs
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
function cliEntry() {
  const explicit = process.env.CODWEN_STANDARD;
  if (explicit && existsSync(explicit)) return explicit;
  try {
    const pkg = require.resolve("@codwen/standard/package.json");
    const bin = join(dirname(pkg), "bin", "codwen.mjs");
    if (existsSync(bin)) return bin;
  } catch {
    /* not installed locally; fall through */
  }
  const npmRoot = spawnSync("npm", ["root", "-g"], {
    encoding: "utf8",
    shell: true,
    windowsHide: true,
  });
  if (npmRoot.status === 0) {
    const bin = join(
      npmRoot.stdout.trim(),
      "@codwen",
      "standard",
      "bin",
      "codwen.mjs",
    );
    if (existsSync(bin)) return bin;
  }
  for (const cand of [
    "E:/gh/standard/bin/codwen.mjs",
    join(homedir(), "standard", "bin", "codwen.mjs"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}
const entry = cliEntry();
if (!entry) {
  console.error(
    "ledger gate: @codwen/standard not found (npm i -g @codwen/standard)",
  );
  process.exit(0);
}
const r = spawnSync(process.execPath, [entry, "track", "check"], {
  stdio: "inherit",
});
process.exit(r.status === null ? 0 : r.status);
`;

// The shim: find the codwen CLI without a global install, then hand it the kind
// and every argument. Local node_modules wins; then the global npm root; then a
// `codwen` already on PATH; else a one-line fix.
const SHIM = `#!/usr/bin/env node
// Codwen '__KIND__' ledger shim - run the codwen CLI here, no install.
// Generated by 'codwen __KIND__ init'; safe to commit and to regenerate.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const KIND = "__KIND__";
const require = createRequire(import.meta.url);
function cliEntry() {
  const explicit = process.env.CODWEN_STANDARD;
  if (explicit && existsSync(explicit)) return explicit;
  try {
    const pkg = require.resolve("@codwen/standard/package.json");
    const bin = join(dirname(pkg), "bin", "codwen.mjs");
    if (existsSync(bin)) return bin;
  } catch {
    /* not installed locally; fall through */
  }
  const npmRoot = spawnSync("npm", ["root", "-g"], {
    encoding: "utf8",
    shell: true,
    windowsHide: true,
  });
  if (npmRoot.status === 0) {
    const bin = join(
      npmRoot.stdout.trim(),
      "@codwen",
      "standard",
      "bin",
      "codwen.mjs",
    );
    if (existsSync(bin)) return bin;
  }
  for (const cand of [
    "E:/gh/standard/bin/codwen.mjs",
    join(homedir(), "standard", "bin", "codwen.mjs"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}
const entry = cliEntry();
if (!entry) {
  console.error("codwen shim: @codwen/standard not found. Install it with:");
  console.error("  npm i -g @codwen/standard    (or add it as a dependency)");
  process.exit(2);
}
const args = [entry, KIND, ...process.argv.slice(2)];
const r = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`;

// ---- per-kind commands ------------------------------------------------------
function requireLedger(root, kind, flags) {
    const reg = loadRegistry(root);
    const sel = typeof flags.tracker === 'string' ? flags.tracker : typeof flags.ledger === 'string' ? flags.ledger : null;
    let ledger = findLedger(reg, sel);
    if (!ledger) {
        const ofKind = reg.ledgers.filter((l) => l.kind === KINDS[kind] || l.kind === kind);
        if (ofKind.length === 1) ledger = ofKind[0];
    }
    if (!ledger) {
        throw new Error(
            `no ${kind} ledger found (looked in ${REGISTRY_PATH}).${reg.ledgers.length === 0 ? ` Run: codwen ${kind} init` : ` Known: ${reg.ledgers.map((l) => l.id).join(', ')}`}`,
        );
    }
    return ledger;
}

function cmdAdd(root, kind, flags) {
    const ledger = requireLedger(root, kind, flags);
    const w = writer(flags);
    if (kind === 'track') {
        const key = need(flags, 'id', 'track add');
        const set = setFromFlags(flags);
        if (!set.title) throw new Error('codwen track add: missing --title');
        const rec = makeRecord({ op: 'add', key, set, by: w });
        const res = appendRecord(root, ledger, rec);
        if (!res.skipped) report(persist(root, ledger, kind, [], commitMessage(kind, 'add', key, ledger), flags), key);
        else report(res, key);
        return 0;
    }
    // handoff / memory: each entry is its own item, keyed by a fresh ULID
    const key = typeof flags.id === 'string' ? flags.id : ulid();
    const set = setFromFlags(flags);
    if (typeof flags.title === 'string') set.title = flags.title;
    const note = typeof flags.note === 'string' ? flags.note : typeof flags.body === 'string' ? flags.body : undefined;
    if (!note && !set.title) throw new Error(`codwen ${kind} add: need --note "..." (or --title)`);
    const rec = makeRecord({ op: 'add', key, set: Object.keys(set).length ? set : undefined, note, by: w });
    const res = appendRecord(root, ledger, rec);
    if (!res.skipped) report(persist(root, ledger, kind, [], commitMessage(kind, 'add', key, ledger), flags), key);
    else report(res, key);
    return 0;
}

function cmdMutate(root, kind, op, flags) {
    const ledger = requireLedger(root, kind, flags);
    const key = need(flags, 'id', `${kind} ${op}`);
    const set = setFromFlags(flags);
    const note = typeof flags.note === 'string' ? flags.note : undefined;
    const rec = makeRecord({ op, key, set: Object.keys(set).length ? set : undefined, note, why: typeof flags.why === 'string' ? flags.why : undefined, by: writer(flags) });
    const res = appendRecord(root, ledger, rec);
    if (res.skipped) report(res, key);
    else report(persist(root, ledger, kind, [], commitMessage(kind, op, key, ledger), flags), key);
    return 0;
}

function cmdList(root, kind, flags) {
    const ledger = requireLedger(root, kind, flags);
    const { records } = readLedger(ledgerFile(root, ledger));
    let items = fold(records).items;
    if (typeof flags.status === 'string') items = items.filter((i) => i.status === flags.status);
    if (kind !== 'track') items = items.sort((a, b) => (a.created < b.created ? 1 : -1)); // newest first
    if (flags.json) {
        process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
        return 0;
    }
    console.log(`${ledger.id}: ${items.length} item(s)`);
    for (const i of items) console.log(`  ${i.key}  [${i.status}]  ${i.title || (i.notes || '').split('\n')[0] || ''}`);
    return 0;
}

function cmdShow(root, kind, flags) {
    const ledger = requireLedger(root, kind, flags);
    const key = need(flags, 'id', `${kind} show`);
    const { byKey } = fold(readLedger(ledgerFile(root, ledger)).records);
    const it = byKey.get(key);
    if (!it) {
        console.error(`${kind} show: no item '${key}'`);
        return 1;
    }
    process.stdout.write(`${JSON.stringify(it, null, 2)}\n`);
    return 0;
}

function cmdView(root, kind, flags) {
    const ledger = requireLedger(root, kind, flags);
    const items = fold(readLedger(ledgerFile(root, ledger)).records).items;
    const paths = writeViewFiles(root, ledger, items);
    if (!flags['no-commit']) {
        const res = commitPaths(root, [ledger.path, ...(ledger.views || []).map((v) => v.path)], `chore(${kind}): regenerate ${ledger.id} views`, { push: !flags['no-push'] });
        console.log(`views written: ${paths.join(', ')}${res.committed ? ' (committed)' : ''}`);
    } else console.log(`views written: ${paths.join(', ')}`);
    return 0;
}

function cmdCheck(root, kind, flags) {
    const reg = loadRegistry(root);
    const ledgers = flags.tracker ? [findLedger(reg, flags.tracker)].filter(Boolean) : reg.ledgers.filter((l) => !kind || l.kind === KINDS[kind] || l.kind === kind);
    if (ledgers.length === 0) {
        if (flags.json) process.stdout.write('{"ledgers":[],"findings":[]}\n');
        else console.log('no ledgers declared');
        return 0;
    }
    const results = ledgers.map((l) => checkLedger(root, l));
    const findings = results.flatMap((r) => r.findings);
    if (flags.json) process.stdout.write(`${JSON.stringify({ ledgers: results, findings }, null, 2)}\n`);
    else {
        for (const r of results) console.log(`${r.ledger}: ${r.records} record(s), ${r.items} item(s), ${r.findings.length} finding(s)  [${r.file}]`);
        for (const f of findings) console.log(`  ${f.kind}: ${f.ref} - ${f.detail}`);
    }
    return findings.length ? 1 : 0;
}

// ---- entry ------------------------------------------------------------------
export function runLedgerCommand(kind, argv, { root = process.cwd() } = {}) {
    const flags = parseFlags(argv);
    const cmd = flags._[0] || (kind === 'track' ? 'list' : 'list');
    try {
        if (flags.help || cmd === 'help' || cmd === '-h') {
            console.log(ledgerHelp(kind));
            return 0;
        }
        validateFlags(kind, cmd, flags);
        switch (cmd) {
            case 'init':
                return cmdInit(root, kind, flags);
            case 'add':
                return cmdAdd(root, kind, flags);
            case 'set':
            case 'note':
            case 'close':
            case 'reopen':
            case 'drop':
            case 'claim':
            case 'release':
                if (kind === 'track' || (kind !== 'track' && ['set', 'note', 'close', 'drop'].includes(cmd))) return cmdMutate(root, kind, cmd, flags);
                return cmdMutate(root, kind, cmd, flags);
            case 'list':
                return cmdList(root, kind, flags);
            case 'show':
                return cmdShow(root, kind, flags);
            case 'view':
                return cmdView(root, kind, flags);
            case 'check':
                return cmdCheck(root, kind, flags);
            case 'import': {
                const ledger = requireLedger(root, kind, flags);
                const r = applyImport(root, ledger, {
                    dryRun: !flags.apply,
                    by: typeof flags.by === 'string' ? flags.by : undefined,
                });
                console.log(`import: ${r.records.length} row(s) to add, ${r.skipped} already present`);
                for (const t of r.trackers || []) console.log(`  ${t.id}: ${t.rows} row(s) -> ${t.imported} new${t.note ? ` (${t.note})` : ''}`);
                console.log(r.dryRun ? '  dry run - pass --apply to write' : `  applied ${r.applied} record(s)`);
                return 0;
            }
            case 'status': {
                const reg = loadRegistry(root);
                console.log(`${reg.ledgers.length} ledger(s):`);
                for (const l of reg.ledgers) console.log(`  ${l.id}  ${l.kind}  ${l.path}`);
                return 0;
            }
            default:
                console.error(`codwen ${kind}: unknown command '${cmd}'`);
                console.error(`  commands: init add set note close reopen drop claim release list show view check status`);
                return 2;
        }
    } catch (e) {
        console.error(`codwen ${kind}: ${e.message}`);
        return 2;
    }
}

export const LEDGER_STATUS = STATUS;
