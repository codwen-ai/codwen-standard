// The ratchet: freeze the debt a project already has, so that "warn by default" does not mean
// "nothing ever improves". A baseline records the checks that were FAILING at adoption time; with
// `enforce: "new"` those are tolerated and every other failure blocks. It may only shrink.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

/** Failures present in the report that are not yet in the baseline. */
export function newFailures(report, baseline = {}) {
  const out = [];
  for (const f of report.facets) {
    const known = new Set(baseline[f.id] ?? []);
    for (const c of f.checks) {
      if (c.status === 'fail' && !known.has(c.id)) out.push({ facet: f.id, check: c.id });
    }
  }
  return out;
}

/** Failures that the report no longer has — the baseline can be tightened by this much. */
export function resolvedFailures(report, baseline = {}) {
  const out = [];
  const nowFailing = new Set(report.facets.flatMap((f) => f.checks.filter((c) => c.status === 'fail').map((c) => `${f.id}::${c.id}`)));
  for (const [facet, checks] of Object.entries(baseline)) {
    for (const check of checks) {
      if (!nowFailing.has(`${facet}::${check}`)) out.push({ facet, check });
    }
  }
  return out;
}

/** Merge the report's current failures into the baseline (monotone: never removes). */
export function mergeBaseline(report, baseline = {}) {
  const out = {};
  for (const f of report.facets) {
    const set = new Set(baseline[f.id] ?? []);
    for (const c of f.checks) if (c.status === 'fail') set.add(c.id);
    if (set.size) out[f.id] = [...set].sort();
  }
  // keep baselines of facets that are not in this run (partial runs must not erase debt)
  for (const [k, v] of Object.entries(baseline)) if (!out[k]) out[k] = v;
  return out;
}

/** Tighten the baseline to exactly the current failures (drops resolved ones). */
export function tightenBaseline(report, baseline = {}) {
  const out = {};
  for (const f of report.facets) {
    const known = new Set(baseline[f.id] ?? []);
    const still = f.checks.filter((c) => c.status === 'fail' && known.has(c.id)).map((c) => c.id);
    if (still.length) out[f.id] = still;
  }
  return out;
}

export function writeBaseline(manifestPath, baseline, { dryRun = false } = {}) {
  if (!manifestPath || !existsSync(manifestPath)) {
    return { ok: false, reason: `no manifest at ${manifestPath} — run \`codwen init\` first` };
  }
  const raw = readFileSync(manifestPath, 'utf8');
  const doc = JSON.parse(raw);
  doc.baseline = baseline;
  if (dryRun) return { ok: true, dryRun: true, doc };
  const indent = /\n\s+"/.test(raw) ? (/\n(\s+)"/.exec(raw)?.[1] ?? '  ') : 2;
  writeFileSync(manifestPath, `${JSON.stringify(doc, null, indent)}\n`, 'utf8');
  return { ok: true, path: manifestPath };
}
