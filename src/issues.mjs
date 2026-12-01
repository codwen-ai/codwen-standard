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
import { table } from './markdown.mjs';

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
  lines.push(...table(['check', 'what is missing', 'fix'], checks.map((c) => [`\`${c.id}\``, cell(c.message), cell(c.fix)])));
  return finishIssue(lines, facet);
}

/** The instruction block and the idempotence marker, after whatever body was built. */
function finishIssue(lines, facet) {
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

/** A gh call that SETS a state can be repeated; one that APPENDS cannot (a lost response to a create
 *  may still have created the issue, so retrying it is how a duplicate is born). */
function isIdempotent(args) {
  return !(args[0] === 'issue' && args[1] === 'create');
}

/** A failure worth retrying: GitHub's 5xx and the network flakes that appear under a burst. */
function isTransient(res) {
  return /(HTTP 5\d\d|504 Gateway|timed out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE|secondary rate limit)/i.test(
    String(res?.error ?? ''),
  );
}

/**
 * Every gh call goes through here. A transient failure on an idempotent call is retried (twice, 500 ms
 * then 1 s), because a sweep that aborts on one 504 across 17 repositories is useless: measured
 * 2026-11-29, mmo's first sweep died exactly that way with `HTTP 504 ... api.github.com/graphql` after
 * filing five of seven facets.
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 */
function ghCall(args, env) {
  for (let attempt = 1; ; attempt++) {
    const res = ghRunner(args, env);
    if (res.ok || !isIdempotent(args) || !isTransient(res) || attempt >= 3) return res;
    sleeper(500 * attempt);
  }
}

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
    ghCall(['label', 'create', name, '--repo', repo, '--force', '--color', color, '--description', 'codwen-standard conformance'], env);
  }
}

/** The idempotence marker a facet's issue body ends with. */
export function facetMarker(facetId) {
  return `<!-- ${BASE_LABEL}:facet=${facetId} -->`;
}

/**
 * A synchronous pause. The write path is deliberately synchronous (the CLI and the tests call
 * `emitIssues` directly and use its return value), so the settle below cannot be an `await`.
 * `Atomics.wait` is permitted on the main thread in Node (unlike in a browser).
 * @param {number} ms
 */
function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Indirection so a test can neutralise the settle (and record the requested pause) instead of waiting. */
let sleeper = sleepSync;

/**
 * Test seam: replace the pause used by the blind-view guard. The recorder receives the same
 * milliseconds the real pause would, so a test can pin the guard without spending 8 seconds.
 * @param {(ms: number) => void} fn
 * @returns the previous sleep, to restore in a `finally`
 */
export function setSleepFn(fn) {
  const prev = sleeper;
  sleeper = fn;
  return prev;
}

/**
 * List the open issues carrying the house label, bodies included, in one call.
 *
 * Deliberately NOT `gh issue list --search`: that endpoint is served from an eventually-consistent
 * search index, so an issue this tool created a couple of minutes earlier is absent from it and the
 * next run opens a DUPLICATE (measured 2026-11-29 in mmo: #52/#53, byte-identical, three minutes
 * apart). The plain list is a replica too, but it converges in seconds rather than minutes --
 * measured 7.5 s with `.copilot-tmp/measure-issue-list-lag.mjs`, which is why the write path also
 * settles when the view looks blind and reconciles duplicates when it finishes.
 * @param {string} repo  `owner/name`
 * @param {NodeJS.ProcessEnv} env
 */
function listLabelled(repo, env) {
  const res = ghCall(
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
  return { ok: true, list };
}

/** The number of the issue in `list` whose body carries this facet's marker, or null. */
function numberIn(list, facetId) {
  const marker = facetMarker(facetId);
  const hit = list.find((issue) => typeof issue?.body === 'string' && issue.body.includes(marker));
  return hit ? hit.number : null;
}

/** The facet id carried by an issue body's marker, or null when the body has no marker. */
export function facetIdInBody(body) {
  const m = /<!-- codwen-standard:facet=([^\s]+) -->/.exec(String(body ?? ''));
  return m ? m[1] : null;
}

/**
 * The facets whose marker appears on MORE THAN ONE open issue, each with its numbers ascending.
 * This is the shape of the replica-lag duplicate, and the only thing `--dry-run --duplicates`
 * needs to report one.
 * @param {Array<{number: number, body?: string}>} list
 * @returns {Array<{facet: string, numbers: number[]}>}
 */
function duplicateMarkers(list) {
  const byFacet = new Map();
  for (const issue of list) {
    const facet = facetIdInBody(issue?.body);
    if (!facet) continue;
    const numbers = byFacet.get(facet) ?? [];
    const n = Number(issue.number);
    if (Number.isInteger(n)) numbers.push(n);
    byFacet.set(facet, numbers);
  }
  return [...byFacet.entries()]
    .filter(([, numbers]) => numbers.length > 1)
    .map(([facet, numbers]) => ({ facet, numbers: numbers.sort((a, b) => a - b) }));
}

/** gh issue create prints the issue URL; take the trailing number, best-effort. */
function parseIssueNumber(stdout) {
  const m = /\/issues\/(\d+)\s*$/.exec(stdout.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Write the body to a temp file, refresh or open the issue, then always delete the temp dir.
 * @param {{facet: string, title: string, labels: string[], body: string}} issue
 * @param {string} repo  `owner/name`
 * @param {Array<{number: number, body?: string}>} view  labelled open issues, listed once per run
 * @param {NodeJS.ProcessEnv} env
 */
function syncIssue(issue, repo, view, env) {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'codwen-issue-'));
    const file = join(dir, 'body.md');
    writeFileSync(file, issue.body, 'utf8');

    const number = numberIn(view, issue.facet);
    if (number) {
      const edit = ghCall(['issue', 'edit', String(number), '--repo', repo, '--body-file', file], env);
      return edit.ok ? { ok: true, action: 'updated', number } : edit;
    }

    ensureLabels(repo, issue.labels, env);
    const create = ghCall(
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
 * A safety net for the replica lag. Re-list at the END of a write run and, wherever more than one
 * issue carries the same facet marker, keep the LOWEST number and close the rest as duplicates.
 *
 * Rationale: `gh issue list` needs ~7.5 s to see a freshly created issue, so two runs seconds apart
 * can each file the same facet -- the later run is blind while it writes, but it can see the pair once
 * it finishes. Best effort by design: a failure here never fails the run, because the issues are
 * already filed.
 * @param {string} repo  `owner/name`
 * @param {string[]} facetIds  the facets this run rendered
 * @param {NodeJS.ProcessEnv} env
 * @param {(message: string) => void} log
 * @returns {Array<{facet: string, number: number, kept: number}>}
 */
function reconcileDuplicates(repo, env, log) {
  const res = listLabelled(repo, env);
  if (!res.ok) return [];
  const closed = [];
  for (const { facet, numbers } of duplicateMarkers(res.list)) {
    const [keep, ...extras] = numbers;
    for (const extra of extras) {
      const r = ghCall(
        [
          'issue',
          'close',
          String(extra),
          '--repo',
          repo,
          '--reason',
          'not planned',
          '--comment',
          `Closed by codwen-standard: duplicate of #${keep}. The issue list is a lagging replica, so two runs seconds apart can each file the same facet; the lowest number is kept.`,
        ],
        env,
      );
      if (r.ok) {
        closed.push({ facet, number: extra, kept: keep });
        log(`closed duplicate #${extra} (kept #${keep}) for ${facet}`);
      }
    }
  }
  return closed;
}

/**
 * The other half of the reporter: close the issues whose finding is GONE. An open issue carrying a
 * facet marker whose facet no longer fails is closed, so a fixed finding does not stay open forever.
 *
 * Uses the facets' OWN statuses, never the severity floor: a facet below `minSeverity` is still
 * failing, and closing its issue because this run chose not to render it would lose a real finding.
 * @param {string} repo  `owner/name`
 * @param {Set<string>} failingIds  every facet id that currently fails, floor or no floor
 * @param {NodeJS.ProcessEnv} env
 * @param {(message: string) => void} log
 * @returns {Array<{facet: string, number: number}>}
 */
function closeResolved(repo, failingIds, env, log) {
  const res = listLabelled(repo, env);
  if (!res.ok) return [];
  const closed = [];
  for (const issue of res.list) {
    const facet = facetIdInBody(issue?.body);
    if (!facet || failingIds.has(facet)) continue;
    const r = ghCall(
      [
        'issue',
        'close',
        String(issue.number),
        '--repo',
        repo,
        '--reason',
        'completed',
        '--comment',
        'Closed by codwen-standard: this facet passes now, so the finding is gone. It will be filed again if it comes back.',
      ],
      env,
    );
    if (r.ok) {
      closed.push({ facet, number: Number(issue.number) });
      log(`closed resolved #${issue.number} (${facet} passes now)`);
    }
  }
  return closed;
}

/**
 * Render (and, when asked, open) one GitHub issue per missing facet.
 * @param {object} report                     a report from runStandard()
 * @param {object} [opts]
 * @param {boolean} [opts.dryRun]             default true: render bodies, touch nothing
 * @param {string|null} [opts.repo]           `owner/name`; defaults to report.repo.gitRemote
 * @param {string[]} [opts.labels]            extra labels, deduped against the built-ins
 * @param {string} [opts.minSeverity]         `critical`|`high`|`medium`|`low` (default `low`)
 * @param {number} [opts.settleMs]            pause before the first create when none of the run's
 *                                            markers is visible yet (default 8000; 0 disables) -- see
 *                                            the blind-view guard in the write path
 * @param {boolean} [opts.duplicates]         dry run only: also READ the open issues and report every
 *                                            facet whose marker appears on more than one of them
 * @param {boolean} [opts.sync]               write only: also CLOSE the issues whose facet passes now,
 *                                            so a fixed finding does not stay open forever
 * @param {string} [opts.token]               passed to gh as GH_TOKEN when present
 * @param {(message: string) => void} [opts.log]
 * @returns {{ dryRun: boolean, repo: string|null, created: Array<{facet: string, title: string, labels: string[], body: string}>, skipped: string[], ok: boolean, error?: string, duplicates?: Array<{facet: string, numbers: number[]}>, closed?: Array<{facet: string, number: number, kept: number}>, resolved?: Array<{facet: string, number: number}> }}
 */
export function emitIssues(report, opts = {}) {
  const dryRun = opts.dryRun !== false;
  const minSeverity = opts.minSeverity ?? 'low';
  const settleMs = Number.isFinite(Number(opts.settleMs)) ? Number(opts.settleMs) : 8000;
  const wantDuplicates = opts.duplicates === true;
  const sync = opts.sync === true;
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
  // The set used by --sync. NOT `created`: that list is filtered by the severity floor, and a facet
  // below the floor is still failing -- closing its issue would silently drop a real finding.
  const failingIds = new Set(
    (report?.facets ?? [])
      .filter((f) => f.status === 'fail' && (f.checks ?? []).some((c) => c.status === 'fail'))
      .map((f) => f.id),
  );

  if (dryRun) {
    // Read-only, and only when explicitly asked for: it looks for the duplicate a lagging replica
    // made, so the mess is visible BEFORE anything is written.
    let duplicates;
    if (wantDuplicates && repo) {
      const view = listLabelled(repo, token ? { ...process.env, GH_TOKEN: token } : process.env);
      if (view.ok) {
        duplicates = duplicateMarkers(view.list);
        log(`dry-run: ${duplicates.length} duplicated marker(s) among the open issues`);
      } else {
        log(`dry-run: could not read the issues (${view.error})`);
      }
    }
    log(`dry-run: ${created.length} issue(s) rendered, nothing written`);
    return { dryRun: true, repo, created, skipped, ok: true, ...(duplicates ? { duplicates } : {}) };
  }

  if (!repo) {
    return { dryRun: false, repo: null, created: [], skipped, ok: false, error: NO_REPO_ERROR };
  }

  const env = token ? { ...process.env, GH_TOKEN: token } : process.env;
  ensureLabels(repo, [BASE_LABEL], env);

  let view = listLabelled(repo, env);
  if (!view.ok) return { dryRun: false, repo, created: [], skipped, ok: false, error: view.error };

  // Blind-view guard: the list is a replica (measured 7.5 s behind). If NONE of the facets we are
  // about to file is visible, this run may be racing a previous one whose issues have not
  // propagated yet -- creating now is exactly how a duplicate is born. Settle once and re-list
  // before writing anything irreversible. Costs nothing on a normal run, where markers are visible.
  if (settleMs > 0 && created.length && created.every((issue) => numberIn(view.list, issue.facet) === null)) {
    log(`no filed facet is visible yet - settling ${settleMs} ms in case another run is ahead of the replica`);
    sleeper(settleMs);
    const again = listLabelled(repo, env);
    if (again.ok) view = again;
  }

  const opened = [];
  const errors = [];
  for (const issue of created) {
    const res = syncIssue(issue, repo, view.list, env);
    if (res.ok) {
      opened.push(issue);
      log(`${res.action} #${res.number ?? '?'} ${issue.title}`);
      continue;
    }
    // A failed create is AMBIGUOUS: GitHub may have accepted it and the response been lost. Look once
    // more before recording a failure, then keep going -- one flaky facet must not abandon the rest of
    // a sweep (measured 2026-11-29: a single 504 ended mmo's run after five of seven facets).
    const again = listLabelled(repo, env);
    const found = again.ok ? numberIn(again.list, issue.facet) : null;
    if (found !== null) {
      opened.push(issue);
      log(`created #${found} ${issue.title} (the first response was lost)`);
      continue;
    }
    errors.push({ facet: issue.facet, error: res.error });
    log(`! ${issue.facet}: ${res.error}`);
  }

  const closed = created.length ? reconcileDuplicates(repo, env, log) : [];
  const resolved = sync ? closeResolved(repo, failingIds, env, log) : [];
  const tail = [closed.length ? `${closed.length} duplicate(s) closed` : null, resolved.length ? `${resolved.length} resolved issue(s) closed` : null]
    .filter(Boolean)
    .join(', ');
  log(`${opened.length} issue(s) opened or refreshed in ${repo}${tail ? `, ${tail}` : ''}`);
  if (errors.length) log(`! ${errors.length} facet(s) could not be filed`);
  return {
    dryRun: false,
    repo,
    created: opened,
    skipped,
    ok: errors.length === 0,
    ...(errors.length ? { errors } : {}),
    closed,
    ...(sync ? { resolved } : {}),
  };
}
