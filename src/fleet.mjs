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

/** Escape text for HTML. Everything interpolated into the page goes through this: a check message or a
 *  directory name is DATA, and a repository called `<script>` must not become executable markup. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The worst severity a repository reports, or null when it has none. */
function worstSeverity(repo) {
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  // `?? []`: a report assembled elsewhere (or a hand-written document passed to --push) may carry no
  // `failing` list at all, and "no findings" must not be a crash.
  return (repo.failing ?? []).map((f) => f.severity).sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9))[0] ?? null;
}

/** The severities the ingest endpoint accepts. A catalog could carry another label, and the endpoint
 *  would reject the whole push for it, so anything off this list is reported as "no worst severity". */
export const PUSH_SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);

/** Where an operator push goes by default: the gateway serves `/v1/standard/push` beside `/v1/agentq/sync`. */
export const DEFAULT_PUSH_URL = 'https://ai.codai.ro/v1/standard/push';

/** A count from a report, as a non-negative integer the schema accepts. */
function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * The document `POST /v1/standard/push` accepts. The endpoint's schema is the contract, so this mapping
 * is pure and pinned by a test: a field renamed here would otherwise be silently dropped by the route.
 * `message`/`fix` are omitted when absent (the schema makes them optional) and truncated to its limits.
 * @param {Awaited<ReturnType<typeof collectFleet>>} fleet
 */
export function buildPushPayload(fleet, opts = {}) {
  const worst = (repo) => {
    const value = worstSeverity(repo);
    return value && PUSH_SEVERITIES.has(value) ? value : null;
  };
  const repos = (fleet.repos ?? []).map((repo) => ({
      repo: String(repo.name),
      root: repo.root ? String(repo.root) : undefined,
      kind: repo.kind ? String(repo.kind) : undefined,
      onboarded: Boolean(repo.standardJson),
      ok: Boolean(repo.ok),
      pass: count(repo.counts?.pass),
      fail: count(repo.counts?.fail),
      info: count(repo.counts?.info),
      worstSeverity: worst(repo),
      failing: (repo.failing ?? []).map((facet) => ({
        facet: String(facet.facet),
        severity: String(facet.severity ?? 'medium'),
        checks: (facet.checks ?? []).map((c) => ({
          id: String(c.id),
          ...(c.message ? { message: String(c.message).slice(0, 600) } : {}),
          ...(c.fix ? { fix: String(c.fix).slice(0, 600) } : {}),
        })),
      })),
    }));
  // The catalogue's own health rides as a RESERVED ROW, not a new top-level field: the ingest schema is
  // closed (a key it does not know is dropped in silence, and adding one would need a migration), while
  // `kind` and `severity` are free strings there - so a row is the one shape accepted with no DDL.
  if (opts.catalogHealth) repos.push(catalogHealthRow(opts.catalogHealth));
  return { generatedAt: new Date(fleet.generatedAt).toISOString(), repos };
}

/** The reserved repository name the catalogue-health row travels under. Consumers must filter it out. */
export const CATALOG_ROW = '__catalog__';

/**
 * The dead-probe audit as a row. `pass`/`fail`/`info` are what the panel already renders, so they are
 * used to mean "probes that can fire" / "probes that cannot" / "undecided" - the one reading that keeps
 * a NEW dead check showing up as a regression against the previous push.
 * @param {Awaited<ReturnType<import('./dead-probes.mjs').auditDeadProbes>>} audit
 */
export function catalogHealthRow(audit) {
  const broken = [
    ...(audit.dead ?? []).map((e) => ({ cls: 'dead', entry: e })),
    ...(audit.deadText ?? []).map((e) => ({ cls: 'dead-text', entry: e })),
  ];
  const judged = count(audit.checks) + count(audit.textChecks);
  return {
    repo: CATALOG_ROW,
    kind: 'catalog',
    onboarded: true,
    ok: broken.length === 0,
    pass: Math.max(0, judged - broken.length),
    fail: broken.length,
    info: count((audit.inconclusiveText ?? []).length),
    worstSeverity: broken.length ? 'medium' : null,
    failing: broken.length
      ? [
          {
            facet: 'catalog.dead-probes',
            severity: 'medium',
            checks: broken.slice(0, 400).map(({ cls, entry }) => ({
              id: `${cls}:${entry.facet}#${entry.id}`,
              message: String(entry.patterns ? entry.patterns.join(' | ') : entry.pattern ?? '').slice(0, 600),
            })),
          },
        ]
      : [],
  };
}

/**
 * Send one fleet document to the ingest endpoint. Throws on a non-2xx: a push that failed must never be
 * reported as a success, because the panel would then show a stale fleet as if it were current.
 * @param {object} payload  from buildPushPayload
 * @param {{url?: string, token?: string, fetch?: Function, timeoutMs?: number}} [opts]
 */
export async function pushFleet(payload, opts = {}) {
  const url = opts.url ?? DEFAULT_PUSH_URL;
  if (!/^https?:\/\//.test(url)) throw new Error(`codwen fleet --push: url must be http(s), got ${url}`);
  const token = opts.token ?? '';
  if (!token) throw new Error('codwen fleet --push: no key - pass --token or set CODAI_API_KEY');
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('codwen fleet --push: no fetch available (node >= 22)');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`codwen fleet --push: HTTP ${response.status} from ${url} - ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

/**
 * The fleet as ONE self-contained HTML page: no external stylesheet, font, image or script, so it works
 * offline, from a file, behind a strict CSP -- and opening it leaks nothing about a private repository to
 * a third party. Pure, so the escaping and the structure are pinned by tests.
 * @param {Awaited<ReturnType<typeof collectFleet>>} fleet
 * @returns {string}
 */
export function renderFleetHtml(fleet) {
  const e = escapeHtml;
  const rows = fleet.repos
    .map((repo) => {
      const worst = worstSeverity(repo);
      return `        <tr>
          <th scope="row"><code>${e(repo.name)}</code></th>
          <td>${e(repo.kind)}</td>
          <td>${repo.standardJson ? 'yes' : '<strong>no</strong>'}</td>
          <td class="num">${repo.counts.pass}</td>
          <td class="num ${repo.ok ? 'ok' : 'bad'}">${repo.counts.fail}</td>
          <td class="num">${repo.counts.info}</td>
          <td>${worst ? `<span class="sev sev-${e(worst)}">${e(worst)}</span>` : '&mdash;'}</td>
        </tr>`;
    })
    .join('\n');

  const details = fleet.repos
    .filter((repo) => repo.failing.length)
    .map((repo) => {
      const items = repo.failing
        .map((facet) => {
          const checks = facet.checks
            .map(
              (c) =>
                `              <li><code>${e(c.id)}</code>${c.message ? ` &mdash; ${e(c.message)}` : ''}${c.fix ? `<br><span class="muted">fix: ${e(c.fix)}</span>` : ''}</li>`,
            )
            .join('\n');
          return `          <li>
            <strong>${e(facet.facet)}</strong> <span class="sev sev-${e(facet.severity)}">${e(facet.severity)}</span>
            <ul>
${checks}
            </ul>
          </li>`;
        })
        .join('\n');
      return `      <section aria-labelledby="r-${e(repo.name)}">
        <h3 id="r-${e(repo.name)}">${e(repo.name)} <span class="muted">&mdash; ${repo.failing.length} missing facet(s)</span></h3>
        <ul>
${items}
        </ul>
      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Codwen fleet verdict (${fleet.repos.length} repositories)</title>
  <style>
    :root {
      --bg: #ffffff; --fg: #14161a; --muted: #5a6270; --line: #d6dae1; --card: #f6f7f9;
      --ok: #1a6b3c; --bad: #a4262c; --crit: #7a1620; --med: #7a5200; --low: #444c59;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #14161a; --fg: #eceef2; --muted: #a5adba; --line: #333a45; --card: #1c2029;
        --ok: #6ed49a; --bad: #ff9aa2; --crit: #ffb3ba; --med: #f0c674; --low: #b6bdc9;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 2rem 1rem 4rem; background: var(--bg); color: var(--fg);
      font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    main { max-width: 68rem; margin: 0 auto; }
    h1 { font-size: 1.5rem; margin: 0 0 .25rem; }
    h3 { font-size: 1.05rem; margin: 1.5rem 0 .5rem; }
    .muted { color: var(--muted); font-weight: 400; }
    .summary { color: var(--muted); margin: 0 0 1.5rem; }
    table { width: 100%; border-collapse: collapse; background: var(--card); }
     /* A seven-column table does not fit a phone. Scrolling it inside its own box keeps the page usable
       instead of clipping the columns a reader needs most (fail count, severity). */
     .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    caption { text-align: left; padding: .5rem 0; color: var(--muted); }
    th, td { text-align: left; padding: .5rem .6rem; border-bottom: 1px solid var(--line); }
    thead th { background: var(--card); }
    td.num { text-align: right; font-variant-numeric: tabular-nums; }
    td.ok { color: var(--ok); }
    td.bad { color: var(--bad); font-weight: 600; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; }
    .sev { font-weight: 600; text-transform: uppercase; font-size: .72em; letter-spacing: .04em; }
    .sev-critical { color: var(--crit); } .sev-high { color: var(--bad); }
    .sev-medium { color: var(--med); } .sev-low { color: var(--low); }
    section { border-top: 1px solid var(--line); padding-top: .5rem; }
    ul { margin: .25rem 0 .5rem; padding-left: 1.2rem; }
    li { margin: .2rem 0; }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
  </style>
</head>
<body>
  <main>
    <h1>Codwen fleet verdict</h1>
    <p class="summary">${fleet.repos.length} repositories &middot; <strong>${fleet.totals.ok}</strong> passing &middot; <strong>${fleet.totals.failing}</strong> with findings &middot; generated ${e(fleet.generatedAt)}</p>
    <div class="table-wrap">
    <table>
      <caption>Verdict per repository. A repository without <code>codwen.standard.json</code> is reported as not onboarded, never as passing.</caption>
      <thead>
        <tr>
          <th scope="col">repository</th>
          <th scope="col">kind</th>
          <th scope="col">onboarded</th>
          <th scope="col">pass</th>
          <th scope="col">fail</th>
          <th scope="col">info</th>
          <th scope="col">worst severity</th>
        </tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
    </div>
${details}
  </main>
</body>
</html>
`;
}
