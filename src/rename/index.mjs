// `codwen rename` — the dispatcher. Subcommands: census, plan, apply, gate, lint, regen.
// Every subcommand reads the SAME manifest, so the sweep, the planner, the gate and the pre-commit
// guard can never disagree. See docs/rename.md and the `rename` skill for the agent procedure.
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { loadManifest, findManifest, RENAME_DIR } from './manifest.mjs';
import { census, renderCensusMd } from './census.mjs';
import { blindReplaceRisks } from './classify.mjs';
import { applyRename } from './apply.mjs';
import { newOffenders, resolvedOffenders, readBaseline, writeBaseline, defaultBaselinePath } from './gate.mjs';
import { buildPlan } from './plan.mjs';
import { regen } from './regen.mjs';

const HELP = `
codwen rename <census|plan|apply|gate|lint|regen> [options]

  A rename/rebrand is a BUILD, not an edit. One manifest (".rename/<id>.json") describes it; every
  step reads that file. Never hand-grep: census first, review, then apply, regen the generated
  artifacts, and gate.

  --manifest <file>      explicit manifest path (default: .rename/<id>.json in the root)
  --id <id>              pick a manifest by id inside .rename/
  --root <dir>           repository root (default: cwd)
  --only a,b             scope apply/gate/lint to paths starting with a,b (one slice at a time)

  census                 read-only: every occurrence, classified (display/ident/record/generated)
      --out <file>       also write the census markdown
  plan                   write .rename/<id>-inventory.md and .rename/<id>-plan.md (slices)
      --out <dir>        output dir (default .rename/)
  apply                  report-only by default; --write performs the display rewrite (idempotent)
  gate                   exit 1 on a NEW display occurrence vs .rename/<id>.baseline.json
      --list             print the current display offenders
      --write-baseline   record the current display offenders as the baseline
  lint                   files a BLIND replace (sed/-replace/codemod) would corrupt — refuse those
  regen                  run the manifest's generated-artifact commands (never hand-edit them)
      --only <prefix>    run only the generated entries whose glob starts with this
      --dry-run          print what would run
`;

function parse(argv) {
  const o = { _: [] };
  const takesValue = new Set(['manifest', 'id', 'root', 'out', 'only', 'baseline']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      o._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (takesValue.has(k)) o[k] = eq === -1 ? argv[++i] : a.slice(eq + 1);
      else o[k] = true;
    } else {
      o._.push(a);
    }
  }
  return o;
}

/** `--only a,b` keeps only occurrences whose path starts with a listed prefix (per-slice runs). */
function onlyPrefixes(opts) {
  const raw = typeof opts.only === 'string' ? opts.only : '';
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

/** Filter a census to the `--only` prefixes (whole result when no prefixes). */
function scoped(c, opts) {
  const only = onlyPrefixes(opts);
  if (!only.length) return c;
  const occurrences = c.occurrences.filter((o) => only.some((p) => o.path.startsWith(p)));
  const byClass = { display: 0, ident: 0, record: 0, generated: 0 };
  for (const o of occurrences) byClass[o.class]++;
  return { ...c, occurrences, byClass };
}

function resolveManifest(root, opts) {
  if (opts.manifest) return loadManifest(opts.manifest);
  const file = findManifest(root, typeof opts.id === 'string' ? opts.id : null);
  if (!file) {
    throw new Error(
      `no rename manifest found in ${join(root, RENAME_DIR)} — create .rename/<id>.json (see docs/rename.md) or pass --manifest`,
    );
  }
  return loadManifest(file);
}

export function runRenameCommand(argv, { root = process.cwd() } = {}) {
  const opts = parse(argv);
  const sub = opts._[0] ?? 'help';
  if (sub === 'help' || sub === '--help' || sub === '-h') {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const manifest = resolveManifest(root, opts);

  if (sub === 'census') {
    const c = census(root, manifest);
    process.stdout.write(renderCensusMd(c));
    if (typeof opts.out === 'string') {
      writeFileSync(resolve(opts.out), renderCensusMd(c), 'utf8');
      process.stdout.write(`\ncensus written to ${opts.out}\n`);
    }
    return 0;
  }

  if (sub === 'plan') {
    const c = census(root, manifest);
    const { inventoryMd, planMd } = buildPlan(root, c);
    const dir = typeof opts.out === 'string' ? resolve(opts.out) : join(root, RENAME_DIR);
    mkdirSync(dir, { recursive: true });
    const inv = join(dir, `${manifest.id}-inventory.md`);
    const pln = join(dir, `${manifest.id}-plan.md`);
    writeFileSync(inv, inventoryMd, 'utf8');
    writeFileSync(pln, planMd, 'utf8');
    process.stdout.write(`inventory -> ${inv}\nplan -> ${pln}\n`);
    return 0;
  }

  if (sub === 'apply') {
    const c = scoped(census(root, manifest), opts);
    const r = applyRename(root, c, manifest, { write: Boolean(opts.write) });
    process.stdout.write(
      `${r.write ? 'rewrote' : 'would rewrite'} ${r.linesChanged} line(s) in ${r.filesChanged} file(s)\n`,
    );
    for (const ch of r.changes) {
      process.stdout.write(`  ${ch.path}:${ch.line}\n    - ${ch.before.trim().slice(0, 160)}\n    + ${ch.after.trim().slice(0, 160)}\n`);
    }
    if (!r.write) process.stdout.write('dry run — pass --write to apply\n');
    return 0;
  }

  if (sub === 'gate') {
    const c = scoped(census(root, manifest), opts);
    const baselineFile = typeof opts.baseline === 'string' ? resolve(opts.baseline) : defaultBaselinePath(root, manifest);
    const baseline = readBaseline(baselineFile);
    if (opts['write-baseline']) {
      writeBaseline(baselineFile, c.occurrences.filter((o) => o.class === 'display').map((o) => `${o.path}::${o.text}`));
      process.stdout.write(`baseline written to ${baselineFile} (${c.byClass.display} offender(s))\n`);
      return 0;
    }
    const offenders = newOffenders(c, baseline.offenders);
    const resolved = resolvedOffenders(c, baseline.offenders);
    if (opts.list) {
      for (const o of offenders) process.stdout.write(`${o.path}:${o.line}:${o.col}  ${o.text}\n`);
    }
    if (offenders.length) {
      process.stdout.write(
        `rename gate: ${offenders.length} NEW display occurrence(s) of the retired term:\n` +
          offenders.map((o) => `  ${o.path}:${o.line}  ${o.text}`).join('\n') +
          `\nFix them, or (only for a genuine record) add the path to skipPaths in the manifest.\n`,
      );
      return 1;
    }
    process.stdout.write(`rename gate: OK${resolved.length ? ` (${resolved.length} baseline row(s) can be removed)` : ''}\n`);
    return 0;
  }

  if (sub === 'lint') {
    const c = scoped(census(root, manifest), opts);
    const risks = blindReplaceRisks(c.occurrences);
    if (!risks.length) {
      process.stdout.write('rename lint: no file mixes display with protected occurrences\n');
      return 0;
    }
    process.stdout.write(`rename lint: ${risks.length} file(s) a blind replace would corrupt:\n`);
    for (const r of risks) process.stdout.write(`  ${r.path} — ${r.reason}\n`);
    process.stdout.write('\nUse `codwen rename apply` (display only), never sed/-replace.\n');
    return 1;
  }

  if (sub === 'regen') {
    const r = regen(root, manifest, { only: typeof opts.only === 'string' ? opts.only : undefined, dryRun: Boolean(opts['dry-run']) });
    for (const x of r.ran) process.stdout.write(`[${x.code === 0 ? 'ok' : 'FAIL'}] ${x.glob}  <-  ${x.command}${x.tail ? `\n    ${x.tail.split('\n').join('\n    ')}` : ''}\n`);
    for (const x of r.skipped) process.stdout.write(`[skip] ${x.glob}\n`);
    return r.ran.some((x) => x.code !== 0) ? 1 : 0;
  }

  process.stderr.write(`codwen rename: unknown subcommand '${sub}'\n${HELP}\n`);
  return 2;
}
