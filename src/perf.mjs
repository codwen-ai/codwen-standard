// `codwen perf` — the timing surface. Two jobs, both re-usable across every repo:
//
//   1. FACTS about how the local hooks are wired (do they scope to staged files? do they run in
//      parallel?) — read statically, no execution, so it is instant and safe in CI.
//   2. NUMBERS: collect the gate/hook wall times a repo already records, keep them as a baseline and
//      report a regression when a gate grows past a tolerance.
//
// It is advisory by default (exit 0). `--strict` turns a regression into exit 1, for CI.
//
// Where the numbers come from, in order of preference:
//   - `docs/performance.md` — the norm: a markdown table `| <gate> | <seconds>s |` (hand- or
//     tool-written). This is what a repo without a gate runner should adopt.
//   - `<root>/.copilot-tmp/build-logs/*.log` — codai's gate runner prints
//     `gate-run: "<name>" took <n>s` and `gate-run: total wall <n>s`.
//   - any extra files in `codwen.standard.json` → `perf.evidence`.
//
// The baseline lives in `codwen.standard.json` → `perf.baseline` (one document per project, the same
// place the facet ratchet lives). A gate that is 25% slower than its baseline is a WARN, never a
// silent fact.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hookSurfaces } from './hooks.mjs';

/** How much a gate may grow before it counts as a regression. */
export const DEFAULT_TOLERANCE_PCT = 25;

const GATE_TIMING_RE = /gate-run:\s*"([^"]+)"\s+took\s+([\d.]+)\s*s/gi;
const GATE_TOTAL_RE = /gate-run:\s*total wall\s+([\d.]+)\s*s/i;
const TABLE_ROW_RE = /^\|\s*`?([A-Za-z0-9:_.\- /]+?)`?\s*\|\s*([\d.]+)\s*s?[^|]*\|/;

/** Read a file, or null if it is not there / not readable. */
function readIf(file) {
  try {
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** `lint-staged` may also be configured inside package.json. */
/**
 * Static facts about the repo's hooks. No command runs, so this is safe and fast everywhere. The
 * resolution (core.hooksPath, `.githooks`, `tool/hooks/bin`, a delegate script) is shared with the
 * `hook-scoped` check so `perf` and `check` can never disagree about where the hooks are.
 * @param {string} root
 * @returns {{ files: Array<{path: string, staged: boolean, parallel: boolean}>, staged: boolean, parallel: boolean }}
 */
export function collectHookFacts(root) {
  const { files, staged, parallel } = hookSurfaces(root);
  return { files: files.map((f) => ({ path: f.path, staged: f.staged, parallel: f.parallel })), staged, parallel };
}

/** Parse `docs/performance.md`'s markdown table: `| <name> | <seconds>s |`. */
function parsePerformanceDoc(text, source, timings) {
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const m = TABLE_ROW_RE.exec(line.trim());
    if (!m) continue;
    const name = m[1].trim();
    const seconds = Number(m[2]);
    if (!name || !Number.isFinite(seconds) || /^-+$/.test(name) || /^(gate|hook|name)$/i.test(name)) continue;
    timings.push({ name, seconds, source });
  }
}

/** Parse a gate-runner log for per-member and total wall times. */
function parseGateLog(text, source, timings) {
  let m;
  GATE_TIMING_RE.lastIndex = 0;
  while ((m = GATE_TIMING_RE.exec(text)) !== null) {
    const seconds = Number(m[2]);
    if (Number.isFinite(seconds)) timings.push({ name: m[1].trim(), seconds, source });
  }
  const total = GATE_TOTAL_RE.exec(text);
  if (total && Number.isFinite(Number(total[1]))) {
    timings.push({ name: 'gate-run:total-wall', seconds: Number(total[1]), source });
  }
}

/** The newest file matching a prefix+extension inside a directory, or null. */
function newestIn(dir, predicate) {
  try {
    if (!existsSync(dir)) return null;
    const files = readdirSync(dir)
      .filter(predicate)
      .map((name) => ({ name, path: join(dir, name), mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return files[0]?.path ?? null;
  } catch {
    return null;
  }
}

/**
 * Collect every timing the repo already records.
 * @param {string} root
 * @param {object} [project]
 * @returns {{ timings: Array<{name: string, seconds: number, source: string}>, evidence: string[] }}
 */
export function collectTimings(root, project = {}) {
  const timings = [];
  const evidence = [];

  const doc = join(root, 'docs', 'performance.md');
  const docText = readIf(doc);
  if (docText) {
    evidence.push('docs/performance.md');
    parsePerformanceDoc(docText, 'docs/performance.md', timings);
  }

  const gateLog = newestIn(join(root, '.copilot-tmp', 'build-logs'), (n) => n.includes('gate') && n.endsWith('.log'));
  if (gateLog) {
    const text = readIf(gateLog);
    if (text) {
      evidence.push(gateLog.replace(root, '').replace(/^[\\/]/, ''));
      parseGateLog(text, 'build-logs', timings);
    }
  }

  for (const rel of project?.standard?.perf?.evidence ?? []) {
    const text = readIf(join(root, rel));
    if (text) {
      evidence.push(rel);
      if (rel.endsWith('.md')) parsePerformanceDoc(text, rel, timings);
      else parseGateLog(text, rel, timings);
    }
  }

  // Keep the slowest record per name: a gate logged many times is judged by its worst run.
  const byName = new Map();
  for (const t of timings) {
    const cur = byName.get(t.name);
    if (!cur || t.seconds > cur.seconds) byName.set(t.name, t);
  }
  return { timings: [...byName.values()].sort((a, b) => b.seconds - a.seconds), evidence };
}

/**
 * The full perf report: hook facts, the numbers, and a regression verdict against the baseline.
 * @param {{root: string, project?: object}} opts
 */
export function runPerf({ root, project = {} }) {
  const hooks = collectHookFacts(root);
  const { timings, evidence } = collectTimings(root, project);
  const perf = project?.standard?.perf ?? {};
  const baseline = perf.baseline ?? {};
  const tolerancePct = Number.isFinite(perf.tolerancePct) ? perf.tolerancePct : DEFAULT_TOLERANCE_PCT;

  const gates = timings.map((t) => {
    const base = typeof baseline[t.name] === 'number' ? baseline[t.name] : null;
    const growthPct = base && base > 0 ? Math.round(((t.seconds - base) / base) * 100) : null;
    const regression = growthPct !== null && growthPct > tolerancePct;
    return { name: t.name, seconds: t.seconds, source: t.source, baseline: base, growthPct, regression };
  });

  return {
    root,
    hooks,
    gates,
    evidence,
    tolerancePct,
    regressions: gates.filter((g) => g.regression).map((g) => g.name),
    examples: {
      staged: hooks.staged,
      parallel: hooks.parallel,
    },
  };
}

/**
 * Merge the current timings into the document's baseline (ratchet up on a real regression, down on a
 * genuine improvement — the baseline always follows the measured truth, so "slower" is never silent).
 * @param {object} standard  the parsed codwen.standard.json
 * @param {Array<{name: string, seconds: number}>} timings
 */
export function mergePerfBaseline(standard, timings) {
  const next = JSON.parse(JSON.stringify(standard ?? {}));
  next.perf = { ...(next.perf ?? {}) };
  next.perf.baseline = { ...(next.perf.baseline ?? {}) };
  for (const t of timings) next.perf.baseline[t.name] = Math.round(t.seconds * 100) / 100;
  return next;
}

/** Write the document with a new perf baseline. `dryRun` returns the text without touching disk. */
export function writePerfBaseline(standardPath, next, { dryRun = true } = {}) {
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (!dryRun) writeFileSync(standardPath, text, 'utf8');
  return text;
}

/** Render the perf report as text. Human output is ASCII-only, one line per gate. */
export function renderPerf(report) {
  const lines = [];
  lines.push(`hooks: staged=${report.hooks.staged ? 'yes' : 'no'} parallel=${report.hooks.parallel ? 'yes' : 'no'} (${report.hooks.files.length} surface(s))`);
  if (!report.gates.length) {
    lines.push('timings: none found. Write docs/performance.md with a `| gate | seconds |` table, or run a gate that logs `gate-run:` lines.');
    return `${lines.join('\n')}\n`;
  }
  lines.push('');
  lines.push('gate                                    latest      base     growth');
  for (const g of report.gates) {
    const latest = `${g.seconds}s`.padStart(8);
    const base = g.baseline === null ? '   -' : `${g.baseline}s`.padStart(8);
    const growth = g.growthPct === null ? '   -' : `${g.growthPct > 0 ? '+' : ''}${g.growthPct}%`;
    lines.push(`${g.name.padEnd(38)} ${latest}  ${base}  ${growth}${g.regression ? '  REGRESSION' : ''}`);
  }
  lines.push('');
  lines.push(
    report.regressions.length
      ? `${report.regressions.length} gate(s) grew past ${report.tolerancePct}%: ${report.regressions.join(', ')}`
      : `no gate grew past ${report.tolerancePct}% of its baseline`,
  );
  return `${lines.join('\n')}\n`;
}
