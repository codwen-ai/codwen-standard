// The `issues` reporter: turn the missing facets of a report into GitHub issues, one per facet,
// idempotently. Dry-run by default -- it renders complete issue bodies and touches nothing.
//
// The contract is deliberately narrow:
//   - never throw into the caller (every failure comes back as { ok: false, error });
//   - never write a file or talk to the network unless --write was asked for;
//   - never interpolate an issue body into a shell string -- the body travels through a temp
//     file path, always.
//
// Idempotence comes from a marker line in the body: `<!-- codwen-standard:facet=<id> -->`. An open
// issue carrying the marker for a facet is refreshed, not duplicated.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const BASE_LABEL = 'codwen-standard';
const NO_REPO_ERROR = 'no repository (pass --repo or set a git remote)';

/** Rank a severity, defaulting to `low` so an unlabelled facet is never dropped silently. */
function rank(severity) {
  return Object.prototype.hasOwnProperty.call(SEV_RANK, severity) ? SEV_RANK[severity] : SEV_RANK.low;
}

/** The rank a `minSeverity` floor imposes; an unknown floor means `low` (report everything). */
function floorOf(minSeverity) {
  return Object.prototype.hasOwnProperty.call(SEV_RANK, minSeverity) ? SEV_RANK[minSeverity] : SEV_RANK.low;
}

/**
 * Pick the facets that deserve an issue: failing, with at least one failing check, and at or
 * above the severity floor. Failing-but-too-quiet facets are returned as `skipped` reasons.
 * @param {Array<object>|undefined} facets
 * @param {string} minSeverity
 */
function select(facets, minSeverity) {
  const floor = floorOf(minSeverity);
  const picked = [];
  const skipped = [];
  for (const facet of facets ?? []) {
    if (facet.status !== 'fail') continue;
    const checks = (facet.checks ?? []).filter((c) => c.status === 'fail');
    if (!checks.length) continue;
    if (rank(facet.severity) > floor) {
      skipped.push(`${facet.id}: severity ${facet.severity ?? 'low'} below ${minSeverity}`);
      continue;
    }
    picked.push({ facet, checks });
  }
  picked.sort((a, b) => rank(a.facet.severity) - rank(b.facet.severity) || a.facet.id.localeCompare(b.facet.id));
  return { picked, skipped };
}

/** The issue title, one per facet: `[standard] <id>: <n> missing check(s)`. */
function issueTitle(facet, count) {
  return `[standard] ${facet.id}: ${count} missing check(s)`;
}

/** Labels for a facet: the house label, its category and severity, plus caller extras (deduped). */
function issueLabels(facet, extra = []) {
  const labels = [BASE_LABEL];
  if (facet.category) labels.push(`standard:${facet.category}`);
  if (facet.severity) labels.push(`severity:${facet.severity}`);
  for (const raw of extra ?? []) {
    const label = String(raw ?? '').trim();
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** Collapse a value into a single Markdown table cell (no newlines, pipes escaped). */
function cell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

/** The full issue body for one facet, ending in the idempotence marker. */
function issueBody(facet, checks) {
  const lines = [];
  lines.push(`## ${facet.title ?? facet.id}`);
  lines.push('');
  lines.push(`- facet: \`${facet.id}\``);
  lines.push(`- level: ${facet.level ?? 'recommended'} | severity: ${facet.severity ?? 'medium'}`);
  if (facet.category) lines.push(`- category: \`${facet.category}\``);
  lines.push(`- missing check(s): ${checks.length}`);
  lines.push('');
  lines.push('| check | what is missing | fix |');
  lines.push('|---|---|---|');
  for (const c of checks) lines.push(`| \`${c.id}\` | ${cell(c.message)} | ${cell(c.fix)} |`);
  const instruction = facet.agent?.instruction;
  if (instruction) {
    lines.push('');
    lines.push(`**Agent:** ${cell(instruction)}`);
  }
  lines.push('');
  lines.push(facetMarker(facet.id));
  return `${lines.join('\n')}\n`;
}

/**
 * Run the `gh` CLI. Never throws and never uses a shell (argv array only, no string
 * interpolation), so a hostile body cannot reach a command line.
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ ok: boolean, stdout?: string, error?: string }}
 */
function runGh(args, env) {
  try {
    const res = spawnSync('gh', args, { encoding: 'utf8', env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    if (res.error) {
      return { ok: false, error: res.error.code === 'ENOENT' ? 'gh CLI not found on PATH' : String(res.error.message ?? res.error) };
    }
    if (res.status !== 0) {
      return { ok: false, error: (res.stderr || res.stdout || `gh exited ${res.status}`).trim() };
    }
    return { ok: true, stdout: res.stdout ?? '' };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/** The live gh runner. Indirection only so a test can record argv instead of spawning (`setGhRunner`). */
let ghRunner = runGh;

/**
 * Test seam: replace the gh runner for the duration of a test. The recorder receives the same argv
 * array the real runner would, so a test can pin ordering and flags without touching github.com or
 * depending on how Windows resolves an extensionless command name.
 * @param {(args: string[], env: NodeJS.ProcessEnv) => { ok: boolean, stdout?: string, error?: string }} fn
 * @returns the previous runner, to restore in a `finally`
 */
export function setGhRunner(fn) {
  const prev = ghRunner;
  ghRunner = fn;
  return prev;
}

/**
 * `gh issue create --label X` fails outright when X does not exist in the repo, which silently
 * turned every create into an error on a fresh repo. `gh label create` is idempotent with `--force`
 * (it updates an existing label instead of failing), so ensuring is always safe.
 * @param {string} repo    `owner/name`
 * @param {string[]} names labels to guarantee
 * @param {NodeJS.ProcessEnv} env
 */
function ensureLabels(repo, names, env) {
  for (const name of names) {
    const color = name === BASE_LABEL ? '0e8a16' : 'ededed';
    ghRunner(['label', 'create', name, '--repo', repo, '--force', '--color', color, '--description', 'codwen-standard conformance'], env);
  }
}

/** The idempotence marker a facet's issue body ends with. */
export function facetMarker(facetId) {
  return `<!-- ${BASE_LABEL}:facet=${facetId} -->`;
}

/**
 * Find the open issue already carrying this facet's marker, if any.
 *
 * Deliberately NOT `gh issue list --search`: that endpoint is served from an eventually-consistent
 * search index, so an issue this tool created a couple of minutes earlier is simply absent from it
 * and the next run opens a DUPLICATE (measured 2026-11-29 in mmo: two byte-identical issues three
 * minutes apart). The plain list endpoint is immediately consistent, so the marker is matched
 * client-side instead of server-side.
 * @param {string} repo      `owner/name`
 * @param {string} facetId
 * @param {NodeJS.ProcessEnv} env
 */
function findExisting(repo, facetId, env) {
  const res = ghRunner(
    ['issue', 'list', '--repo', repo, '--label', BASE_LABEL, '--state', 'open', '--limit', '100', '--json', 'number,title,body'],
    env,
  );
  if (!res.ok) return res;
  let list;
  try {
    list = JSON.parse(res.stdout || '[]');
  } catch {
    return { ok: false, error: 'could not parse gh issue list output' };
  }
  if (!Array.isArray(list)) return { ok: false, error: 'unexpected gh issue list output' };
  const marker = facetMarker(facetId);
  const hit = list.find((issue) => typeof issue?.body === 'string' && issue.body.includes(marker));
  return { ok: true, number: hit ? hit.number : null };
}

/** gh issue create prints the issue URL; take the trailing number, best-effort. */
function parseIssueNumber(stdout) {
  const m = /\/issues\/(\d+)\s*$/.exec(stdout.trim());
  return m ? Number(m[1]) : null;
}

/** Write the body to a temp file, refresh or open the issue, then always delete the temp dir. */
function syncIssue(issue, repo, env) {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'codwen-issue-'));
    const file = join(dir, 'body.md');
    writeFileSync(file, issue.body, 'utf8');

    const found = findExisting(repo, issue.facet, env);
    if (!found.ok) return found;

    if (found.number) {
      const edit = ghRunner(['issue', 'edit', String(found.number), '--repo', repo, '--body-file', file], env);
      return edit.ok ? { ok: true, action: 'updated', number: found.number } : edit;
    }

    ensureLabels(repo, issue.labels, env);
    const create = ghRunner(
      ['issue', 'create', '--repo', repo, '--title', issue.title, '--body-file', file, '--label', issue.labels.join(',')],
      env,
    );
    if (!create.ok) return create;
    return { ok: true, action: 'created', number: parseIssueNumber(create.stdout) };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort: a leftover temp dir must never fail the run */
      }
    }
  }
}

/**
 * Render (and, when asked, open) one GitHub issue per missing facet.
 * @param {object} report                     a report from runStandard()
 * @param {object} [opts]
 * @param {boolean} [opts.dryRun]             default true: render bodies, touch nothing
 * @param {string|null} [opts.repo]           `owner/name`; defaults to report.repo.gitRemote
 * @param {string[]} [opts.labels]            extra labels, deduped against the built-ins
 * @param {string} [opts.minSeverity]         `critical`|`high`|`medium`|`low` (default `low`)
 * @param {string} [opts.token]               passed to gh as GH_TOKEN when present
 * @param {(message: string) => void} [opts.log]
 * @returns {{ dryRun: boolean, repo: string|null, created: Array<{facet: string, title: string, labels: string[], body: string}>, skipped: string[], ok: boolean, error?: string }}
 */
export function emitIssues(report, opts = {}) {
  const dryRun = opts.dryRun !== false;
  const minSeverity = opts.minSeverity ?? 'low';
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const token = opts.token ?? process.env.GITHUB_TOKEN;
  const repo = opts.repo ?? report?.repo?.gitRemote ?? null;

  const { picked, skipped } = select(report?.facets, minSeverity);
  const created = picked.map(({ facet, checks }) => ({
    facet: facet.id,
    title: issueTitle(facet, checks.length),
    labels: issueLabels(facet, opts.labels),
    body: issueBody(facet, checks),
  }));

  if (dryRun) {
    log(`dry-run: ${created.length} issue(s) rendered, nothing written`);
    return { dryRun: true, repo, created, skipped, ok: true };
  }

  if (!repo) {
    return { dryRun: false, repo: null, created: [], skipped, ok: false, error: NO_REPO_ERROR };
  }

  const env = token ? { ...process.env, GH_TOKEN: token } : process.env;
  ensureLabels(repo, [BASE_LABEL], env);
  const opened = [];
  for (const issue of created) {
    const res = syncIssue(issue, repo, env);
    if (!res.ok) return { dryRun: false, repo, created: opened, skipped, ok: false, error: res.error };
    opened.push(issue);
    log(`${res.action} #${res.number ?? '?'} ${issue.title}`);
  }
  log(`${opened.length} issue(s) opened or refreshed in ${repo}`);
  return { dryRun: false, repo, created: opened, skipped, ok: true };
}
