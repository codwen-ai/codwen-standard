// Gate — freeze the rename debt as a baseline that may only SHRINK, exactly like the standard's own
// ratchet. The rename is "done" when the display offenders reach the target (zero, or the frozen
// id rows); a NEW display occurrence of the retired term fails the gate. Same file the pre-commit
// guard reads, so CI and the hook can never disagree.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function defaultBaselinePath(root, manifest) {
  return resolve(root, '.rename', `${manifest.id}.baseline.json`);
}

const key = (o) => `${o.path}::${o.text}`;

/** Display occurrences not present in the baseline — the NEW offenders. */
export function newOffenders(censusResult, baseline = []) {
  const known = new Set(baseline);
  const out = [];
  const seen = new Set();
  for (const o of censusResult.occurrences) {
    if (o.class !== 'display') continue;
    const k = key(o);
    if (known.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(o);
  }
  return out;
}

/** Baseline entries the census no longer has — the baseline can be tightened by this much. */
export function resolvedOffenders(censusResult, baseline = []) {
  const present = new Set(censusResult.occurrences.filter((o) => o.class === 'display').map(key));
  return baseline.filter((k) => !present.has(k));
}

export function readBaseline(file) {
  if (!existsSync(file)) return { offenders: [] };
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { offenders: [] };
  }
}

export function writeBaseline(file, offenders) {
  writeFileSync(file, `${JSON.stringify({ offenders: [...new Set(offenders)].sort() }, null, 2)}\n`, 'utf8');
}
