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
import { loadCatalog } from "./catalog.mjs";
import { buildFileList, createGlobber } from "./glob.mjs";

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
 * @param {{roots?: string[], catalog?: object}} [options]
 * @returns {Promise<{repositories: string[], checks: number, dead: object[], partial: object[]}>}
 */
export async function auditDeadProbes({
  roots = [],
  catalog = loadCatalog(),
} = {}) {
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

  return {
    repositories: repos.map((r) => r.name),
    checks: checks.length,
    dead,
    partial,
  };
}

/** The human form. DEAD first, because that is the class that needs a decision. */
export function renderDeadProbes(report) {
  const lines = [];
  for (const entry of report.dead) {
    lines.push(
      `DEAD     ${entry.facet}#${entry.id} — matched 0/${report.repositories.length} repositories`,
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
  lines.push("");
  lines.push(
    `file-exists checks: ${report.checks}; DEAD ${report.dead.length}; PARTIAL ${report.partial.length}`,
  );
  if (report.dead.length) {
    lines.push(
      "A DEAD check is a decision: fix the pattern if the artefact exists under another name, or",
    );
    lines.push(
      "leave it if the feature is genuinely absent — do NOT widen a check to make a finding go away.",
    );
  }
  return `${lines.join("\n")}\n`;
}
