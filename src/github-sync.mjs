// github-sync.mjs - two-way, idempotent sync between a Codwen Ledger and GitHub Issues.
//
// The shape mirrors `issues.mjs` (the facet reporter): a marker line in the issue body is the
// identity, and the module NEVER interpolates a body into a shell string -- every `gh` call goes
// through execFileSync with an argv array, so a hostile title/body cannot reach a command line.
//
// THE IDENTITY: each ledger item maps to one issue by a marker embedded in the body:
//   <!-- codwen-ledger:<ledgerId>:<key> -->
// An item whose status is `done` or `dropped` maps to a CLOSED issue; any other status maps to an
// open issue whose title/body reflect the item's current fields.
//
// WHY IT IS SPLIT: `planSync` is a pure function of (items, issues) -- no IO, no env -- so the whole
// matching/idempotence contract is testable with fixtures. `listIssues` is the only reader and
// `applySync` the only writer; `syncLedger` wires them together and is ENV-GATED: without a token it
// returns { skipped: true, reason } and touches nothing (no fs read, no network, never throws).
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

import { LEDGER_EXT, fold, ledgerFile, readLedger } from './ledger.mjs';

// A status that means "the issue should be closed". Everything else keeps the issue open.
export const CLOSED_STATUS = ['done', 'dropped'];

/** Escape a string for literal use inside a RegExp. */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalise a body for comparison: CRLF -> LF, strip trailing whitespace. */
function normBody(s) {
  return String(s ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+$/g, '');
}

/** The idempotency marker embedded in an issue body for one (ledger, item) pair. */
export function markerFor(ledgerId, key) {
  if (!ledgerId) throw new Error('markerFor needs a ledgerId');
  if (!key) throw new Error('markerFor needs a key');
  return `<!-- codwen-ledger:${ledgerId}:${key} -->`;
}

/** The item key carried by an issue body for this ledgerId, or null when the body does not match. */
export function keyFromBody(body, ledgerId) {
  if (!body || !ledgerId) return null;
  const re = new RegExp(`<!--\\s*codwen-ledger:${escapeRe(ledgerId)}:([^\\s>]+)\\s*-->`);
  const m = re.exec(body);
  return m ? m[1] : null;
}

/** The issue title for an item: `[<ledgerId>] <key>: <title>` (the title suffix is optional). */
export function issueTitle(item, ledgerId) {
  const suffix = item && item.title ? `: ${item.title}` : '';
  return `[${ledgerId}] ${item.key}${suffix}`;
}

/** The full issue body for an item, deterministic, ending in the marker line. */
export function issueBody(item, ledgerId) {
  const lines = [];
  const meta = [];
  if (item.group) meta.push(`- group: \`${item.group}\``);
  if (item.status) meta.push(`- status: \`${item.status}\``);
  if (item.priority) meta.push(`- priority: \`${item.priority}\``);
  if (item.owner) meta.push(`- owner: \`${item.owner}\``);
  if (meta.length) lines.push(...meta, '');
  if (item.notes) lines.push(item.notes, '');
  lines.push(markerFor(ledgerId, item.key));
  return `${lines.join('\n')}\n`;
}

/** The fields of a matching issue that differ from the item's desired state. */
function diffIssue(issue, item, ledgerId) {
  const changes = {};
  const wantTitle = issueTitle(item, ledgerId);
  const wantBody = issueBody(item, ledgerId);
  if (String(issue.title ?? '') !== wantTitle) changes.title = wantTitle;
  if (normBody(issue.body) !== normBody(wantBody)) changes.body = wantBody;
  return changes;
}

/** True when an issue's state reads as closed, tolerating `CLOSED`/`closed`/`state=closed`. */
function isClosed(issue) {
  return String(issue && issue.state ? issue.state : '').toLowerCase() === 'closed';
}

/**
 * PURE planner: match ledger items to issues by marker and decide what to do. No IO, no env.
 * @param {Array<object>} items folded ledger items (need `key`, `status`, `title`, ...)
 * @param {Array<object>} issues `{ number, title, body, state }` from `gh issue list --json`
 * @param {{ ledgerId: string }} opts
 * @returns {{ ledgerId: string, create: Array<object>, update: Array<{issue:object,item:object,changes:object}>, close: Array<object> }}
 */
export function planSync(items, issues, { ledgerId } = {}) {
  const id = ledgerId || 'ledger';
  const byKey = new Map();
  for (const issue of issues ?? []) {
    const k = keyFromBody(issue && issue.body, id);
    if (k && !byKey.has(k)) byKey.set(k, issue);
  }

  const create = [];
  const update = [];
  const close = [];

  for (const item of items ?? []) {
    if (!item || !item.key) continue;
    const closed = CLOSED_STATUS.includes(item.status);
    const issue = byKey.get(item.key);

    if (!issue) {
      // A finished item with no issue never gets one created just to be closed.
      if (!closed) create.push(item);
      continue;
    }
    if (closed) {
      if (!isClosed(issue)) close.push(issue);
      continue;
    }
    // An open item whose issue is already closed still gets its fields refreshed below.
    const changes = diffIssue(issue, item, id);
    if (Object.keys(changes).length) update.push({ issue, item, changes });
  }

  return { ledgerId: id, create, update, close };
}

/** Run `gh` with an argv array (never a shell string). Throws on a non-zero exit. */
function runGh(args, env) {
  return execFileSync('gh', args, { encoding: 'utf8', env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
}

/** The issue number from a `gh issue create` URL, or null when it cannot be parsed. */
function numberFromUrl(text) {
  const m = /\/issues\/(\d+)\s*$/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * Apply a plan through the `gh` CLI. With `dryRun` (the default) nothing is run and the actions are
 * reported instead. Every failure is captured in `failed` rather than thrown, so one bad issue
 * never aborts the rest.
 * @param {object} plan the output of `planSync`
 * @param {{ repo?: string, dryRun?: boolean, env?: NodeJS.ProcessEnv }} opts
 */
export function applySync(plan, { repo, dryRun = true, env = process.env } = {}) {
  const result = { dryRun: !!dryRun, created: [], updated: [], closed: [], failed: [] };
  const id = plan && plan.ledgerId ? plan.ledgerId : 'ledger';

  if (dryRun) {
    for (const item of plan?.create ?? []) result.created.push({ key: item.key, number: null, dryRun: true });
    for (const u of plan?.update ?? []) result.updated.push({ key: u.item.key, number: u.issue.number, changes: u.changes, dryRun: true });
    for (const issue of plan?.close ?? []) result.closed.push({ number: issue.number, dryRun: true });
    return result;
  }

  for (const item of plan?.create ?? []) {
    try {
      const out = runGh(['issue', 'create', '--repo', repo, '--title', issueTitle(item, id), '--body', issueBody(item, id)], env);
      result.created.push({ key: item.key, number: numberFromUrl(out), ok: true });
    } catch (err) {
      result.failed.push({ action: 'create', key: item.key, error: String(err && err.message ? err.message : err) });
    }
  }

  for (const u of plan?.update ?? []) {
    const args = ['issue', 'edit', String(u.issue.number), '--repo', repo];
    if (Object.prototype.hasOwnProperty.call(u.changes, 'title')) args.push('--title', u.changes.title);
    if (Object.prototype.hasOwnProperty.call(u.changes, 'body')) args.push('--body', u.changes.body);
    try {
      runGh(args, env);
      result.updated.push({ key: u.item.key, number: u.issue.number, changes: u.changes, ok: true });
    } catch (err) {
      result.failed.push({ action: 'edit', number: u.issue.number, error: String(err && err.message ? err.message : err) });
    }
  }

  for (const issue of plan?.close ?? []) {
    try {
      runGh(['issue', 'close', String(issue.number), '--repo', repo], env);
      result.closed.push({ number: issue.number, ok: true });
    } catch (err) {
      result.failed.push({ action: 'close', number: issue.number, error: String(err && err.message ? err.message : err) });
    }
  }

  return result;
}

/**
 * Read the issues of a repo as `{ number, title, body, state }`. This is the ONLY reader and the
 * only place a GitHub call is made. Requires an env carrying a token. Throws on failure.
 * @param {string} repo `owner/name`
 * @param {{ env?: NodeJS.ProcessEnv, limit?: number }} opts
 */
export function listIssues(repo, { env = process.env, limit = 500 } = {}) {
  // `--state all` is required: without it closed issues are invisible and a `done` item would be
  // re-created as a duplicate on the next run, breaking idempotence.
  const out = runGh(
    ['issue', 'list', '--repo', repo, '--json', 'number,title,body,state', '--limit', String(limit), '--state', 'all'],
    env,
  );
  return JSON.parse(out);
}

/**
 * Wire the ledger, the issue list and the plan together. ENV-GATED: with no token this returns
 * `{ skipped: true, reason }` before any fs read or network call, and it never throws.
 * @param {string} root repo root
 * @param {{ id?: string, path: string }} ledger a ledger descriptor (id + repo-relative path)
 * @param {{ repo?: string, dryRun?: boolean, env?: NodeJS.ProcessEnv, token?: string, issues?: Array<object>, ledgerId?: string }} opts
 */
export function syncLedger(root, ledger, { repo, dryRun = true, env = process.env, token, issues, ledgerId } = {}) {
  const id = ledgerId || (ledger && ledger.id) || (ledger && ledger.path ? basename(ledger.path, LEDGER_EXT) : '') || 'ledger';

  const t = token ?? (env && (env.GH_TOKEN || env.GITHUB_TOKEN));
  if (!t) return { skipped: true, reason: 'no GH_TOKEN (set GH_TOKEN/GITHUB_TOKEN, or run gh auth login)' };
  if (!repo) return { skipped: true, reason: 'no repository (pass { repo })' };

  let items;
  try {
    const file = ledgerFile(root, ledger);
    const { records } = readLedger(file);
    items = fold(records).items;
  } catch (err) {
    return { ok: false, error: `cannot read ledger ${ledger && ledger.path}: ${err && err.message ? err.message : err}` };
  }

  let issueList = issues;
  if (!issueList) {
    try {
      issueList = listIssues(repo, { env });
    } catch (err) {
      return { ok: false, error: `gh issue list failed: ${err && err.message ? err.message : err}` };
    }
  }

  const plan = planSync(items, issueList, { ledgerId: id });
  const applied = applySync(plan, { repo, dryRun, env });

  return {
    ok: true,
    skipped: false,
    dryRun: !!dryRun,
    ledgerId: id,
    repo,
    items: items.length,
    issues: issueList.length,
    planned: { create: plan.create.length, update: plan.update.length, close: plan.close.length },
    applied,
  };
}
