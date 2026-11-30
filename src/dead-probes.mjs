// An audit of the catalog's `file-exists` checks against a set of REAL repositories.
//
// Why this exists: a check whose every pattern matches nothing in the whole set cannot be satisfied by
// anyone, and a check that fails forever is worse than one that declines — it files a finding no fix
// can close. Found live on 2026-11-30: `data.migrations#migration-journal` listed
// `**/migrations/meta/_journal.json` and `**/journal.json`, while eight of seventeen repositories keep
// the journal at `<x>/drizzle/meta/_journal.json`. The leading underscore means `**/journal.json` never
// matched it, so the check reported "no migration journal" for every repository that had one. Two more
// of the same class were found the same way (`cost.model#cost-declared`, `privacy.data#subprocessors`).
//
// The two classes it separates, which a report that only says "failed" cannot:
//   DEAD     every pattern matched 0 repositories. Either the pattern is wrong (the feature exists and
//            the probe cannot see it) or nothing here has the feature yet — and only a human can say
//            which, so the entry carries the patterns for that reading.
//   PARTIAL  the check matches somewhere, but some of its patterns match nothing anywhere. In a catalog
//            that lists alternatives per ecosystem (`pytest.ini`, `build.gradle`, `.tool-versions`,
//            `**/app/+layout.*` for SvelteKit) this is EXPECTED, not a defect: measure, do not assume.
import { loadCatalog } from './catalog.mjs';
import { buildFileList, createGlobber } from './glob.mjs';
import { runCheck } from './checks.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// `checks.mjs` keeps its two verdict literals private; mirroring them here is cheaper than widening
// another module's public surface for the sake of one caller that compares its verdicts.
const PASS = 'pass';
const FAIL = 'fail';

/** Below this many roots the audit cannot tell "absent here" from "absent everywhere", so it refuses. */
const MIN_ROOTS = 2;

/** The last path segment, for the report — a root is reported by name, never by full path. */
function nameOf(root) {
  const trimmed = root.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return cut === -1 ? trimmed : trimmed.slice(cut + 1);
}

/** Every `file-exists` check in the catalog, with the pattern list it will be judged by. */
export function fileExistsChecks(catalog = loadCatalog()) {
  const checks = [];
  for (const facet of catalog.facets) {
    for (const check of facet.checks ?? []) {
      if (check.type !== "file-exists") continue;
      const patterns = check.anyOf ?? (check.path ? [check.path] : []);
      if (patterns.length)
        checks.push({ facet: facet.id, id: check.id, patterns });
    }
  }
  return checks;
}

/**
 * Every `text-match` check in the catalog. Its regex can be dead the same way a glob can: it compiles,
 * and it matches nothing anywhere — which is why the checks whose pattern was never double-quoted (a
 * `^` without `m`, a PCRE-only `(?m)`) were recorded here as catalogue defects before this audit ran.
 */
export function textMatchChecks(catalog = loadCatalog()) {
  const checks = [];
  for (const facet of catalog.facets) {
    for (const check of facet.checks ?? []) {
      if (check.type !== 'text-match' || typeof check.pattern !== 'string') continue;
      checks.push({ facet: facet.id, id: check.id, pattern: check.pattern, kind: check });
    }
  }
  return checks;
}

/** Every manifest check — `dep-present` and `script-present`: a NAME, with no pattern that can be wrong. */
export function manifestChecks(catalog = loadCatalog()) {
  const checks = [];
  for (const facet of catalog.facets) {
    for (const check of facet.checks ?? []) {
      if (check.type === 'dep-present') {
        const names = check.deps ?? [];
        if (names.length) checks.push({ facet: facet.id, id: check.id, type: check.type, names, kind: check });
      } else if (check.type === 'script-present' && check.script) {
        checks.push({ facet: facet.id, id: check.id, type: check.type, names: [check.script], kind: check });
      }
    }
  }
  return checks;
}

/** `check:brand` and `brand:check` are the same tokens in another order — a real defect, not a wording. */
export function tokenKey(name) {
  return String(name)
    .toLowerCase()
    .split(/[:\-_.]+/)
    .filter(Boolean)
    .sort()
    .join(':');
}

/**
 * The manifest checks no repository satisfies.
 *
 * These are deliberately NOT called DEAD. A glob can be WRONG — the artefact exists and the probe cannot
 * see it — but a manifest check names a dependency or a script key directly, so "no repository declares
 * it" measures ADOPTION, which is the whole point of a standard: the repository is expected to add it.
 * One thing here IS a defect, and it is reported separately: a key one repository spells as the same
 * tokens in another order (a `check:brand` where the check asks for `brand:check`), which is how a check
 * silently measures nothing at all.
 *
 * @returns {Promise<Array<{facet: string, id: string, type: string, names: string[], nearMiss: string[]}>>}
 */
export async function auditManifestChecks(repos, catalog = loadCatalog()) {
  const checks = manifestChecks(catalog);
  const declared = { 'dep-present': new Set(), 'script-present': new Set() };
  for (const repo of repos) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(repo.root, 'package.json'), 'utf8'));
    } catch {
      // A repository with no readable package.json declares nothing; that is not an error here.
      continue;
    }
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}), ...(pkg.peerDependencies ?? {}), ...(pkg.optionalDependencies ?? {}) };
    for (const key of Object.keys(deps)) declared['dep-present'].add(key);
    for (const key of Object.keys(pkg.scripts ?? {})) declared['script-present'].add(key);
  }

  const unadopted = [];
  for (const check of checks) {
    let adopted = false;
    for (const repo of repos) {
      const glob = createGlobber(repo.root, { files: repo.files });
      const res = await runCheck(check.kind, { root: repo.root, glob });
      if (res.status === PASS) {
        adopted = true;
        break;
      }
    }
    if (adopted) continue;
    const near = new Set();
    for (const name of check.names) {
      const want = tokenKey(name);
      for (const key of declared[check.type]) if (tokenKey(key) === want) near.add(key);
    }
    unadopted.push({ facet: check.facet, id: check.id, type: check.type, names: check.names, nearMiss: [...near] });
  }
  return unadopted;
}

/**
 * @param {{roots?: string[], catalog?: object}} [options]
 * @returns {Promise<{repositories: string[], checks: number, dead: object[], partial: object[]}>}
 */
export async function auditDeadProbes({
  roots = [],
  minRoots = MIN_ROOTS,
  deep = false,
  history = [],
  catalog = loadCatalog(),
} = {}) {
  // A single repository cannot separate "no pattern matches this anywhere" from "this repository does
  // not have the thing": with one root the audit reported 17 DEAD checks that were merely absent there.
  // Refusing is the honest answer; a caller that means it lowers `minRoots` deliberately.
  if (roots.length < minRoots) {
    return {
      refused: "too-few-roots",
      provided: roots.length,
      minRoots,
      roots: roots.map((root) => nameOf(root)),
    };
  }
  const checks = fileExistsChecks(catalog);

  const repos = [];
  for (const root of roots) {
    repos.push({ root, name: nameOf(root), files: await buildFileList(root) });
  }

  const dead = [];
  const partial = [];
  for (const check of checks) {
    const matched = [];
    const never = new Set(check.patterns);
    for (const repo of repos) {
      const glob = createGlobber(repo.root, { files: repo.files });
      let hit = false;
      for (const pattern of check.patterns) {
        const found = glob(pattern);
        if (found && found.length) {
          hit = true;
          never.delete(pattern);
        }
      }
      if (hit) matched.push(repo.name);
    }
    const entry = {
      facet: check.facet,
      id: check.id,
      patterns: check.patterns,
      matched,
      matchedCount: matched.length,
    };
    if (matched.length === 0) dead.push(entry);
    else if (never.size) partial.push({ ...entry, neverMatched: [...never] });
  }

  // A regex can be dead the same way a glob can, and the engine already knows how to run one, so it is
  // asked per repository instead of re-implementing the scan here. An INCONCLUSIVE verdict (the
  // engine's own truncated "sampled scan") is never reported as DEAD: "we did not look everywhere" is
  // not "it is not there", and a false fact is worse than a missing one.
  const textChecks = textMatchChecks(catalog);
  const deadText = [];
  const inconclusiveText = [];
  for (const check of textChecks) {
    const matched = [];
    let truncated = false;
    const mode = check.kind.mode ?? 'any';
    for (const repo of repos) {
      const glob = createGlobber(repo.root, { files: repo.files });
      const result = await runCheck(check.kind, { root: repo.root, glob, deep });
      // "Alive" = the regex matched text somewhere, and the verdict for that depends on the mode: an
      // `any`/`all` check PASSES when it matches, while a `none` check PASSES precisely when it matches
      // NOTHING. Reading PASS as "matched" would have inverted all 8 of the catalogue's `none` checks.
      if (result.status === 'info') truncated = true;
      else if (result.status === PASS && mode !== 'none') matched.push(repo.name);
      else if (result.status === FAIL && mode === 'none') matched.push(repo.name);
    }
    const entry = {
      facet: check.facet,
      id: check.id,
      pattern: check.pattern,
      mode,
      matched,
      matchedCount: matched.length,
    };
    if (matched.length > 0) continue;
    // Absence is only evidence of death for a check that is SUPPOSED to match. A `none` check passes by
    // matching nothing, so a silent one says "this guard detects nothing here" — which cannot be told
    // apart from "nothing to detect". Both that and a truncated scan are reported as unproven, never dead.
    if (mode === 'none') inconclusiveText.push({ ...entry, unproven: 'silent none-check' });
    else if (truncated) inconclusiveText.push({ ...entry, unproven: 'truncated scan' });
    else deadText.push(entry);
  }

  const manifest = manifestChecks(catalog);
  const unadopted = await auditManifestChecks(repos, catalog);

  const report = {
    repositories: repos.map((r) => r.name),
    checks: checks.length,
    dead,
    partial,
    textChecks: textChecks.length,
    deadText,
    inconclusiveText,
    manifestChecks: manifest.length,
    unadopted,
  };
  if (history.length) annotateSince(report, history);
  return report;
}

/** The human form. DEAD first, because that is the class that needs a decision. */
export function renderDeadProbes(report) {
  if (report.refused === 'too-few-roots') {
    return [
      `REFUSED  too-few-roots — ${report.provided} root(s) given, ${report.minRoots} required.`,
      '         With fewer roots, a check that matches nothing is indistinguishable from a check whose',
      '         artefact this one repository simply does not have. Pass more --repos, or lower the floor',
      '         deliberately with --min-roots 1 if "absent here" is the question you are asking.',
      '',
    ].join('\n');
  }
  const lines = [];
  for (const entry of report.dead) {
    lines.push(
      `DEAD     ${entry.facet}#${entry.id}${entry.since ? ` (since ${entry.since})` : ""} — matched 0/${report.repositories.length} repositories`,
    );
    lines.push(`         patterns: ${entry.patterns.join(" | ")}`);
  }
  for (const entry of report.partial) {
    lines.push(
      `PARTIAL  ${entry.facet}#${entry.id} — matched ${entry.matchedCount}/${report.repositories.length} (${entry.matched.join(",")})`,
    );
    lines.push(
      `         pattern(s) that matched NOTHING anywhere: ${entry.neverMatched.join(" | ")}`,
    );
  }
  for (const entry of report.deadText ?? []) {
    lines.push(
      `DEAD-TEXT ${entry.facet}#${entry.id}${entry.since ? ` (since ${entry.since})` : ""} — matched 0/${report.repositories.length} repositories`,
    );
    lines.push(`          pattern: ${entry.pattern}`);
  }
  for (const entry of report.inconclusiveText ?? []) {
    lines.push(
      `UNPROVEN  ${entry.facet}#${entry.id} — ${entry.unproven ?? 'inconclusive'}: NOT proof of death`,
    );
    lines.push(`          pattern: ${entry.pattern}`);
  }
  lines.push("");
  lines.push(
    `file-exists checks: ${report.checks}; DEAD ${report.dead.length}; PARTIAL ${report.partial.length}`,
  );
  if (report.textChecks !== undefined) {
    lines.push(
      `text-match checks: ${report.textChecks}; DEAD ${(report.deadText ?? []).length}; UNPROVEN ${(report.inconclusiveText ?? []).length}`,
    );
  }
  if (report.dead.length) {
    lines.push(
      "A DEAD check is a decision: fix the pattern if the artefact exists under another name, or",
    );
    lines.push(
      "leave it if the feature is genuinely absent — do NOT widen a check to make a finding go away.",
    );
  }
  const nearMiss = (report.unadopted ?? []).filter((u) => (u.nearMiss ?? []).length);
  for (const entry of nearMiss) {
    lines.push(`NEAR-MISS ${entry.facet}#${entry.id} — asks for ${entry.names.join("/")}, but a repository declares ${entry.nearMiss.join("/")}`);
  }
  for (const entry of report.unadopted ?? []) {
    if ((entry.nearMiss ?? []).length) continue;
    lines.push(`UNADOPTED ${entry.facet}#${entry.id} — no repository declares ${entry.type === "dep-present" ? "dep" : "script"} ${entry.names.join("/")}`);
  }
  if (report.manifestChecks !== undefined) {
    lines.push(
      `manifest checks: ${report.manifestChecks}; UNADOPTED ${(report.unadopted ?? []).length} (of which ${nearMiss.length} near-miss)`,
    );
    if ((report.unadopted ?? []).length) {
      lines.push(
        "UNADOPTED is not a defect: a manifest check names a dep or a script directly, so nobody declaring it",
      );
      lines.push(
        "is ADOPTION, and the fix is a repository adding it. A NEAR-MISS is a defect: the same tokens in",
      );
      lines.push("another order is how a check measures nothing while looking satisfied.");
    }
  }
  return `${lines.join("\n")}\n`;
}

/** A history record is one run: the date, and the ids that were dead on it. */
export function readHistory(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    // No file, or an unreadable one: an empty history is the honest answer, and the first run creates it.
    return [];
  }
}

/** The id form a history record stores, so a facet's check can be looked up by one key. */
export function deadKey(entry) {
  return `${entry.facet}#${entry.id}`;
}

/**
 * Annotate every dead entry with the first date the history saw it, so a report can say "dead on the
 * fleet since <date>" instead of only "dead now". An entry with no record is NEW and is dated today -
 * which is exactly what the recorder writes if it is asked to.
 */
export function annotateSince(report, history, today = new Date().toISOString().slice(0, 10)) {
  const firstSeen = new Map();
  for (const record of history) {
    for (const key of [...(record.dead ?? []), ...(record.deadText ?? [])]) {
      const seen = firstSeen.get(key);
      if (!seen || String(record.date) < String(seen)) firstSeen.set(key, record.date);
    }
  }
  for (const entry of [...(report.dead ?? []), ...(report.deadText ?? [])]) {
    entry.since = firstSeen.get(deadKey(entry)) ?? today;
  }
  return report;
}

/** Today's record, replacing any earlier record for the same date: a re-run the same day is not history. */
export function recordHistory(report, history, today = new Date().toISOString().slice(0, 10)) {
  const record = {
    date: today,
    dead: (report.dead ?? []).map(deadKey),
    deadText: (report.deadText ?? []).map(deadKey),
    unproven: (report.inconclusiveText ?? []).map(deadKey),
  };
  return [...history.filter((r) => r.date !== today), record].sort((a, b) =>
    String(a.date).localeCompare(String(b.date)),
  );
}
