// The fleet view: one verdict per repository, in one document.
//
// This is the data source a dashboard reads. It is deliberately in-process (it calls `runStandard` per
// root rather than spawning a CLI per repository), so a 17-repository sweep costs one Node start and the
// output is one object -- a page, a job summary or an agent can consume it without parsing N reports.
//
// The first version of this logic lived in a PowerShell script that shelled out to `codwen issues` once
// per repository. That worked, but it could not be tested, it lost its counters to a wrong regex, and two
// of its runs swept zero repositories while reporting success (2026-11-29). Here it is a function.
import { loadCatalog } from './catalog.mjs';
import { loadProject } from './manifest.mjs';
import { runStandard } from './run.mjs';

/** The counts a verdict is summarised with. Kept in one place so the JSON and the Markdown agree. */
export function summarise(report) {
  const counts = { pass: 0, fail: 0, info: 0, waived: 0, skipped: 0, off: 0, notApplicable: 0 };
  const failing = [];
  for (const facet of report?.facets ?? []) {
    const status = facet.status ?? 'skipped';
    if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
    else if (status === 'not-applicable') counts.notApplicable += 1;
    if (status !== 'fail') continue;
    failing.push({
      facet: facet.id,
      title: facet.title,
      severity: facet.severity ?? 'low',
      level: facet.level,
      checks: (facet.checks ?? []).filter((c) => c.status === 'fail').map((c) => ({ id: c.id, message: c.message, fix: c.fix })),
    });
  }
  // Worst first: a critical facet the reader must act on should not sit under three low ones.
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  failing.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9) || a.facet.localeCompare(b.facet));
  return { counts, failing };
}

/**
 * Run the standard over several repositories.
 * @param {object} opts
 * @param {string[]} opts.roots          repository roots, in the order they should be reported
 * @param {object} [opts.catalog]        a loaded catalog, shared across roots (it is read-only)
 * @param {boolean} [opts.deep]
 * @param {string} [opts.level]
 * @param {string[]} [opts.facets]
 * @param {(m: string) => void} [opts.log]
 * @returns {Promise<{
 *   generatedAt: string,
 *   repos: Array<{root: string, name: string, kind: string, standardJson: boolean, profileError: boolean,
 *                 ok: boolean, counts: object, failing: Array<object>}>,
 *   totals: {repos: number, ok: boolean|number, failing: number, bySeverity: object}
 * }>}
 */
export async function collectFleet(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const catalog = opts.catalog ?? loadCatalog();
  const roots = opts.roots ?? [];
  const repos = [];

  for (const root of roots) {
    const project = loadProject({ root });
    // A repository without `codwen.standard.json` still gets a row: "not onboarded" is a fact a panel
    // should show, and hiding it would make a missing repo look like a passing one.
    const report = await runStandard({
      root: project.root,
      project,
      catalog,
      deep: Boolean(opts.deep),
      level: opts.level,
      facets: opts.facets,
    });
    const { counts, failing } = summarise(report);
    repos.push({
      root: project.root,
      name: project.slug ?? project.root,
      kind: project.kind ?? 'unknown',
      standardJson: Boolean(project.standardPath),
      profileError: (project.errors ?? []).length > 0,
      ok: counts.fail === 0,
      counts,
      failing,
    });
    log(`${repos.at(-1).name}: ${counts.pass} pass / ${counts.fail} fail (${failing.length} facet(s) missing)`);
  }

  const bySeverity = {};
  for (const repo of repos) {
    for (const facet of repo.failing) bySeverity[facet.severity] = (bySeverity[facet.severity] ?? 0) + 1;
  }
  return {
    generatedAt: new Date().toISOString(),
    repos,
    totals: {
      repos: repos.length,
      ok: repos.filter((r) => r.ok).length,
      failing: repos.filter((r) => !r.ok).length,
      bySeverity,
    },
  };
}

/**
 * The fleet as a Markdown table plus a per-repository detail list -- what a job summary or a static page
 * shows. Pure, so the shape is pinned by a test.
 * @param {Awaited<ReturnType<typeof collectFleet>>} fleet
 * @returns {string}
 */
export function renderFleetMd(fleet) {
  const lines = [];
  lines.push(`# Fleet verdict (${fleet.repos.length} repositories, ${fleet.generatedAt})`);
  lines.push('');
  lines.push(`**${fleet.totals.ok} passing**, **${fleet.totals.failing} with findings**.`);
  lines.push('');
  lines.push('| repository | kind | onboarded | pass | fail | info | worst severity |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  for (const repo of fleet.repos) {
    const worst = repo.failing.map((f) => f.severity).sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9))[0] ?? '—';
    lines.push(
      `| \`${repo.name}\` | ${repo.kind} | ${repo.standardJson ? 'yes' : '**no**'} | ${repo.counts.pass} | ${repo.counts.fail} | ${repo.counts.info} | ${worst} |`,
    );
  }
  for (const repo of fleet.repos) {
    if (!repo.failing.length) continue;
    lines.push('');
    lines.push(`## ${repo.name} — ${repo.failing.length} missing facet(s)`);
    for (const facet of repo.failing) {
      // The message is what a reader acts on ("missing absent.txt"), the id is what an agent greps for:
      // both belong in the line.
      const detail = facet.checks.map((c) => `\`${c.id}\`${c.message ? ` ${c.message}` : ''}`).join('; ');
      lines.push(`- **${facet.facet}** (${facet.severity}): ${detail}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
