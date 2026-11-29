// Scaffold: create the files a failing check needs, from `templates/`.
//
// The one invariant that matters is that a scaffold NEVER overwrites an existing file. A scaffold
// adds a missing file, or tops up an append-template such as `.gitignore`; anything else is
// reported as skipped so a human or an agent decides. `dryRun` (the default) reports exactly what
// a real run would write without touching the disk.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { PACKAGE_ROOT } from './catalog.mjs';

const TEMPLATES_DIR = join(PACKAGE_ROOT, 'templates');
const APPEND_TEMPLATE = 'gitignore-append.txt';
const PLACEHOLDER = /\{\{(project\.slug|profile|year)\}\}/g;

/** Expand the documented placeholders in `text` from `vars`. */
function expand(text, vars) {
  return String(text).replace(PLACEHOLDER, (_, key) => vars[key] ?? '');
}

/** Repo-relative, forward-slashed path for a resolved destination. */
function repoPath(root, dest) {
  return relative(root, dest).split(sep).join('/');
}

/** The set of check ids that are currently failing inside one report facet. */
function failingChecks(facetResult) {
  const out = new Set();
  for (const c of facetResult?.checks ?? []) if (c.status === 'fail') out.add(c.id);
  return out;
}

/**
 * The non-empty template lines the existing text does not already contain, by exact line match.
 * @returns {{added: string[], missing: number}}
 */
function linesToAppend(existing, content) {
  const have = new Set(existing.split(/\r?\n/));
  const added = content.split(/\r?\n/).filter((l) => l.trim() !== '' && !have.has(l));
  return { added, missing: added.length };
}

/** Write a new file, creating parent directories. A no-op under `dryRun`. */
function writeNewFile(dest, content, dryRun) {
  if (dryRun) return;
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, content, 'utf8');
}

/** Handle an append-template: create it when absent, otherwise append only the missing lines. */
function applyAppend({ dest, rel, content, dryRun, created, skipped }) {
  if (!existsSync(dest)) {
    writeNewFile(dest, content, dryRun);
    created.push(rel);
    return;
  }
  const existing = readFileSync(dest, 'utf8');
  const { added, missing } = linesToAppend(existing, content);
  if (missing === 0) {
    skipped.push(`${rel} (already up to date)`);
    return;
  }
  if (!dryRun) {
    const glue = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    writeFileSync(dest, `${existing}${glue}${added.join('\n')}\n`, 'utf8');
  }
  created.push(rel);
}

/**
 * Scaffold the files that a report says are missing.
 *
 * @param {object} args
 * @param {string} args.root
 * @param {object} args.catalog            the loaded catalog (`byId` is required)
 * @param {object} args.project            from loadProject()
 * @param {object} args.report             from runStandard()
 * @param {string[]} [args.facets]         restrict to these facet ids
 * @param {boolean} [args.dryRun]          default true: report only, write nothing
 * @returns {{created: string[], skipped: string[]}}
 */
export function applyScaffold({ root, catalog, project, report, facets = [], dryRun = true }) {
  const base = resolve(root);
  const created = [];
  const skipped = [];
  const planned = new Set();
  const vars = {
    'project.slug': project?.slug ?? 'project',
    profile: project?.profiles?.[0] ?? 'core',
    year: String(new Date().getFullYear()),
  };
  const only = facets?.length ? new Set(facets) : null;

  for (const facetResult of report?.facets ?? []) {
    if (only && !only.has(facetResult.id)) continue;
    const facet = catalog?.byId?.get(facetResult.id);
    if (!facet?.scaffold?.length) continue;
    const failing = failingChecks(facetResult);

    for (const entry of facet.scaffold) {
      // `always` tops up regardless of the check; otherwise the check must be failing right now,
      // so a passing check is never scaffolded for.
      if (entry.when !== 'always' && !failing.has(entry.id)) continue;

      const rel = expand(entry.to, vars).split(sep).join('/');
      const dest = resolve(base, rel);
      if (dest !== base && !dest.startsWith(base + sep)) {
        skipped.push(`${rel} (refused: destination escapes the repository root)`);
        continue;
      }
      // Two facets may legitimately want the same file (a LICENSE, a docs index). Plan it once:
      // the first facet to claim it wins and the rest are reported, so the list has no duplicates.
      if (planned.has(dest)) {
        skipped.push(`${rel} (already planned by another facet)`);
        continue;
      }

      const templatePath = join(TEMPLATES_DIR, entry.template);
      if (!existsSync(templatePath)) {
        skipped.push(`${rel} (template ${entry.template} not found)`);
        continue;
      }
      const content = expand(readFileSync(templatePath, 'utf8'), vars);
      planned.add(dest);

      if (basename(entry.template) === APPEND_TEMPLATE) {
        applyAppend({ dest, rel: repoPath(base, dest), content, dryRun, created, skipped });
        continue;
      }
      if (existsSync(dest)) {
        skipped.push(`${repoPath(base, dest)} (exists - never overwritten)`);
        continue;
      }
      writeNewFile(dest, content, dryRun);
      created.push(repoPath(base, dest));
    }
  }

  return { created, skipped };
}
