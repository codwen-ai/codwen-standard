// Behaviour tests for the `issues` reporter. The report object is built by hand so the test pins
// the exact rendering contract without running the catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { emitIssues, facetIdInBody, facetMarker, setGhRunner, setSleepFn } from '../src/issues.mjs';

// The blind-view guard pauses before the first create; a test must never actually wait. Install a
// recording no-op for the whole file -- the dedicated guard test asserts on what it recorded.
const sleeps = [];
setSleepFn((ms) => sleeps.push(ms));

/** A minimal report: one failing facet with two failing checks, one passing facet. */
function sampleReport() {
  return {
    repo: { gitRemote: null },
    facets: [
      {
        id: 'sec-headers',
        title: 'Security headers',
        category: 'security',
        level: 'core',
        severity: 'high',
        status: 'fail',
        checks: [
          { id: 'csp', status: 'fail', message: 'Content-Security-Policy header not set', fix: 'Add a CSP' },
          { id: 'hsts', status: 'fail', message: 'Strict-Transport-Security missing', fix: 'Set HSTS' },
          { id: 'x-frame', status: 'pass', message: 'ok' },
        ],
      },
      {
        id: 'readme',
        title: 'README',
        category: 'docs',
        level: 'core',
        severity: 'low',
        status: 'pass',
        checks: [{ id: 'exists', status: 'pass' }],
      },
    ],
  };
}

function tempIssueDirs() {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('codwen-issue-'));
}

test('dry run is the default and renders one complete issue per failing facet', () => {
  const res = emitIssues(sampleReport());
  assert.equal(res.dryRun, true);
  assert.equal(res.ok, true);
  assert.equal(res.created.length, 1);

  const issue = res.created[0];
  assert.equal(issue.facet, 'sec-headers');
  assert.equal(issue.title, '[standard] sec-headers: 2 missing check(s)');
  assert.match(issue.body, /<!-- codwen-standard:facet=sec-headers -->/);
  // The header is padded to its column widths, so the assertion is on the
  // columns rather than on one spacing: it still fails if a column is renamed
  // or dropped, and it no longer pins the unpadded shape the table used to have.
  assert.match(issue.body, /^\|\s*check\s+\|\s*what is missing\s+\|\s*fix\s+\|$/m);
  assert.ok(!issue.body.includes('|---|---|---|'), 'an unpadded delimiter row is the defect this pins');
  assert.ok(issue.body.includes('Content-Security-Policy header not set'));
  assert.ok(issue.body.includes('Strict-Transport-Security missing'));
  assert.ok(!issue.body.includes('x-frame'), 'a passing check must not appear in the table');
});

test('labels are the built-ins plus extras, deduped', () => {
  const res = emitIssues(sampleReport(), { labels: ['codwen-standard', 'team-security', ''] });
  assert.deepEqual(res.created[0].labels, ['codwen-standard', 'standard:security', 'severity:high', 'team-security']);
  assert.equal(res.created[0].labels.filter((l) => l === 'codwen-standard').length, 1);
});

test('minSeverity filters facets below the floor and reports them as skipped', () => {
  const res = emitIssues(sampleReport(), { minSeverity: 'critical' });
  assert.equal(res.created.length, 0);
  assert.equal(res.ok, true);
  assert.ok(res.skipped.some((s) => s.startsWith('sec-headers')));

  const atFloor = emitIssues(sampleReport(), { minSeverity: 'high' });
  assert.equal(atFloor.created.length, 1, 'a facet at the floor must still be reported');
});

test('dryRun false without a repository returns ok:false and writes nothing', () => {
  const before = tempIssueDirs();
  const res = emitIssues(sampleReport(), { dryRun: false });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'no repository (pass --repo or set a git remote)');
  assert.equal(res.created.length, 0);
  assert.deepEqual(tempIssueDirs(), before, 'no temp body file may be created');
});

test('labels are created before the issue, because gh refuses an unknown --label', () => {
  // Record argv through the seam rather than spawning gh: deterministic, cross-platform, no network.
  // The reason the order matters is that `gh issue create --label X` fails outright when X is absent,
  // which made every create a silent error on a repo that had never seen the labels.
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') return { ok: true, stdout: '[]' };
    if (args[0] === 'issue' && args[1] === 'create') return { ok: true, stdout: 'https://github.com/o/r/issues/7\n' };
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo' });
    assert.equal(res.ok, true, `the run must succeed, got: ${res.error ?? ''}`);
    assert.equal(res.created[0].number, undefined, 'the created list carries the rendered issue, not the number');

    const labelIdx = calls.findIndex((c) => c.startsWith('label create'));
    const createIdx = calls.findIndex((c) => c.startsWith('issue create'));
    assert.ok(labelIdx !== -1, 'the house label must be ensured');
    assert.ok(createIdx !== -1, 'the failing facet must open an issue');
    assert.ok(labelIdx < createIdx, 'labels must exist before the create, else gh errors');
    assert.ok(calls[labelIdx].includes('--force'), 'ensuring a label must be idempotent');
    assert.ok(calls[createIdx].includes('--label'), 'the create must carry the labels');

    const everyLabelBeforeCreate = calls
      .slice(0, createIdx)
      .filter((c) => c.startsWith('label create'))
      .length;
    assert.ok(everyLabelBeforeCreate >= 3, 'the house, category and severity labels must all be ensured first');
  } finally {
    setGhRunner(prev);
  }
});

test('the facet lookup does not go through the search index', () => {
  // Pinned because `gh issue list --search` is served from an eventually-consistent index: on
  // 2026-11-29 that produced two byte-identical issues in mmo, three minutes apart -- the second run
  // simply could not see the first. The plain list endpoint is immediately consistent.
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') return { ok: true, stdout: '[]' };
    if (args[0] === 'issue' && args[1] === 'create') return { ok: true, stdout: 'https://github.com/o/r/issues/7\n' };
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo' });
    assert.equal(res.ok, true, res.error ?? '');
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.some((c) => c.includes('--search')), false, 'the lookup must not use the search index');
  const listCall = calls.find((c) => c.startsWith('issue list'));
  assert.ok(listCall, 'the lookup must list the labelled open issues');
  assert.ok(listCall.includes('--label codwen-standard'), 'the list must be scoped to the house label');
  assert.ok(listCall.includes('body'), 'the body must be fetched so the marker can be matched client-side');
});

test('an existing issue carrying the facet marker is refreshed, never duplicated', () => {
  const body = `stale body\n\n${facetMarker('sec-headers')}\n`;
  const calls = [];
  const logs = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      return { ok: true, stdout: JSON.stringify([{ number: 42, title: 'old title', body }]) };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo', log: (m) => logs.push(m) });
    assert.equal(res.ok, true, res.error ?? '');
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.some((c) => c.startsWith('issue create')), false, 'a marker match must not open a second issue');
  const edit = calls.find((c) => c.startsWith('issue edit'));
  assert.ok(edit, 'the existing issue must be refreshed');
  assert.ok(edit.startsWith('issue edit 42 '), `the edit must target #42, got: ${edit}`);
  assert.ok(
    logs.some((m) => m.startsWith('updated #42')),
    `the log must name the refreshed issue, got: ${logs.join(' | ')}`,
  );
});

test('a foreign issue with the house label but no marker is not clobbered', () => {
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      return { ok: true, stdout: JSON.stringify([{ number: 7, title: 'someone else', body: 'no marker here' }]) };
    }
    if (args[0] === 'issue' && args[1] === 'create') return { ok: true, stdout: 'https://github.com/o/r/issues/9\n' };
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo' });
    assert.equal(res.ok, true, res.error ?? '');
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.some((c) => c.startsWith('issue edit')), false, 'an issue without the marker must not be edited');
  assert.ok(calls.some((c) => c.startsWith('issue create')), 'a new issue must be opened instead');
});

test('the emitted body and the lookup share one marker definition', () => {
  const rendered = emitIssues(sampleReport()).created[0].body;
  assert.ok(rendered.includes(facetMarker('sec-headers')), 'the body must carry the exported marker');
  assert.equal(facetMarker('x'), '<!-- codwen-standard:facet=x -->');
});

test('a blind view settles once and re-lists before creating anything', () => {
  // Measured 2026-11-29: `gh issue list` needs ~7.5 s to see a fresh issue, so a run that starts
  // seconds after another one sees an empty view and would create a byte-identical duplicate.
  // When none of the run's markers is visible, the guard pauses and looks again.
  const body = `already filed\n\n${facetMarker('sec-headers')}\n`;
  const calls = [];
  const logs = [];
  sleeps.length = 0;
  let listed = 0;
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      listed += 1;
      // Blind at first (the replica has not caught up), correct on the re-list after the settle.
      return { ok: true, stdout: listed === 1 ? '[]' : JSON.stringify([{ number: 11, title: 'old', body }]) };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo', log: (m) => logs.push(m), settleMs: 25 });
    assert.equal(res.ok, true, res.error ?? '');
  } finally {
    setGhRunner(prev);
  }
  assert.deepEqual(sleeps, [25], 'the guard must settle exactly once, for the configured pause');
  // Three listings: the guard's, the one after the settle (which is what saves the duplicate), and
  // the reconcile's. Dropping the settle re-list would make this 2 and the create assertion fail.
  assert.equal(listed, 3, 'guard list, settle re-list, then the reconcile list');
  assert.equal(calls.some((c) => c.startsWith('issue create')), false, 'a run that saw the issue must not create it');
  assert.ok(calls.some((c) => c.startsWith('issue edit 11 ')), 'it must refresh the issue the re-list found');
  assert.ok(logs.some((m) => m.includes('settling 25 ms')), 'the pause must be explained in the log');
});

test('a visible marker skips the settle entirely', () => {
  const body = `already filed\n\n${facetMarker('sec-headers')}\n`;
  sleeps.length = 0;
  const prev = setGhRunner((args) => {
    if (args[0] === 'issue' && args[1] === 'list') {
      return { ok: true, stdout: JSON.stringify([{ number: 5, title: 'old', body }]) };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo', settleMs: 25 });
    assert.equal(res.ok, true, res.error ?? '');
  } finally {
    setGhRunner(prev);
  }
  assert.deepEqual(sleeps, [], 'a normal run must not pause at all');
});

test('the end-of-run reconcile closes the higher number of a duplicated marker', () => {
  // The safety net: once the run is over the replica has usually caught up, so a duplicate created by
  // a concurrent run becomes visible and is closed, keeping the lowest number.
  const body = `duplicated\n\n${facetMarker('sec-headers')}\n`;
  const calls = [];
  const logs = [];
  let listed = 0;
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      listed += 1;
      // 1st list: the lookup view (only #8 visible). 2nd list: the reconcile view (both visible).
      const rows =
        listed === 1
          ? [{ number: 8, title: 'old', body }]
          : [
              { number: 8, title: 'old', body },
              { number: 9, title: 'old', body },
            ];
      return { ok: true, stdout: JSON.stringify(rows) };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo', log: (m) => logs.push(m) });
    assert.equal(res.ok, true, res.error ?? '');
    assert.deepEqual(res.closed, [{ facet: 'sec-headers', number: 9, kept: 8 }]);
  } finally {
    setGhRunner(prev);
  }
  assert.ok(calls.some((c) => c.startsWith('issue edit 8 ')), 'the lowest number must be refreshed');
  assert.equal(calls.some((c) => c.startsWith('issue edit 9 ')), false, 'the duplicate must not be edited');
  const close = calls.find((c) => c.startsWith('issue close'));
  assert.ok(close?.startsWith('issue close 9 '), `the duplicate 9 must be closed, got: ${close}`);
  assert.ok(close.includes('--reason not planned'), 'a duplicate is closed as not planned');
  assert.ok(logs.some((m) => m.includes('closed duplicate #9')), 'the closure must be reported');
});

test('facetIdInBody reads the marker and refuses a body without one', () => {
  assert.equal(facetIdInBody(`x\n${facetMarker('ci.performance')}\n`), 'ci.performance');
  assert.equal(facetIdInBody('a plain issue body'), null);
  assert.equal(facetIdInBody(undefined), null);
});

test('dry run touches nothing unless --duplicates asks, and the default makes no call at all', () => {
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    return { ok: true, stdout: '[]' };
  });
  try {
    const plain = emitIssues(sampleReport(), { repo: 'owner/repo' });
    assert.equal(plain.ok, true);
    assert.equal(plain.duplicates, undefined);
    assert.deepEqual(calls, [], 'a plain dry run must not talk to the network');

    const asked = emitIssues(sampleReport(), { repo: 'owner/repo', duplicates: true });
    assert.equal(asked.ok, true);
    assert.deepEqual(asked.duplicates, [], 'no duplicate among an empty list');
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.some((c) => c.startsWith('issue list')), true, '--duplicates must read the issues');
  assert.equal(calls.some((c) => c.startsWith('issue create') || c.startsWith('issue edit') || c.startsWith('issue close')), false, '--duplicates must still write nothing');
});

test('--duplicates reports a marker filed twice, without writing', () => {
  const body = `dup\n\n${facetMarker('sec-headers')}\n`;
  const calls = [];
  const logs = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    return {
      ok: true,
      stdout: JSON.stringify([
        { number: 3, title: 'a', body },
        { number: 4, title: 'b', body },
        { number: 5, title: 'c', body: `other\n\n${facetMarker('readme')}\n` },
      ]),
    };
  });
  try {
    const res = emitIssues(sampleReport(), { repo: 'owner/repo', duplicates: true, log: (m) => logs.push(m) });
    assert.deepEqual(res.duplicates, [{ facet: 'sec-headers', numbers: [3, 4] }]);
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.every((c) => c.startsWith('issue list')), true, 'the report is read-only');
  assert.ok(logs.some((m) => m.includes('1 duplicated marker(s)')), 'the count must be reported');
});

test('--sync closes only the issues whose facet passes now', () => {
  // The subtle half: a facet BELOW the severity floor is still failing. It is not rendered, but its
  // issue must not be closed -- doing so would silently drop a real finding.
  const report = {
    repo: { gitRemote: null },
    facets: [
      {
        id: 'sec-headers',
        title: 'Security headers',
        category: 'security',
        level: 'core',
        severity: 'high',
        status: 'fail',
        checks: [{ id: 'csp', status: 'fail', message: 'missing', fix: 'add it' }],
      },
      {
        id: 'low-thing',
        title: 'Quiet thing',
        category: 'docs',
        level: 'core',
        severity: 'low',
        status: 'fail',
        checks: [{ id: 'x', status: 'fail', message: 'missing', fix: 'add it' }],
      },
    ],
  };
  const marker = (id) => `x\n\n${facetMarker(id)}\n`;
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      return {
        ok: true,
        stdout: JSON.stringify([
          { number: 1, title: 'rendered', body: marker('sec-headers') },
          { number: 2, title: 'quiet', body: marker('low-thing') },
          { number: 3, title: 'fixed', body: marker('fixed-thing') },
        ]),
      };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(report, { dryRun: false, repo: 'owner/repo', minSeverity: 'high', sync: true });
    assert.equal(res.ok, true, res.error ?? '');
    assert.deepEqual(res.resolved, [{ facet: 'fixed-thing', number: 3 }]);
  } finally {
    setGhRunner(prev);
  }
  const closes = calls.filter((c) => c.startsWith('issue close'));
  assert.equal(closes.length, 1, `exactly one issue may be closed, got: ${JSON.stringify(closes)}`);
  assert.ok(closes[0].startsWith('issue close 3 '), 'the resolved facet is the one closed');
  assert.ok(closes[0].includes('--reason completed'), 'a resolved finding is closed as completed');
  assert.ok(calls.some((c) => c.startsWith('issue edit 1 ')), 'the still-failing rendered facet is refreshed');
  assert.equal(calls.some((c) => c.includes('issue close 2 ')), false, 'a below-floor but failing facet must stay open');
});

test('without --sync no issue is closed', () => {
  const calls = [];
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      return { ok: true, stdout: JSON.stringify([{ number: 3, title: 'fixed', body: `x\n\n${facetMarker('fixed-thing')}\n` }]) };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo' });
    assert.equal(res.resolved, undefined);
  } finally {
    setGhRunner(prev);
  }
  assert.equal(calls.some((c) => c.startsWith('issue close')), false, 'closing is opt-in');
});

test('a transient 5xx on a readable call is retried instead of ending the run', () => {
  // Measured live: `HTTP 504 Gateway Timeout (https://api.github.com/graphql)` ended a sweep after
  // five of seven facets. A read is idempotent, so retrying it is safe.
  const calls = [];
  sleeps.length = 0;
  let lists = 0;
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      lists += 1;
      if (lists === 1) return { ok: false, error: 'HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)' };
      return { ok: true, stdout: '[]' };
    }
    if (args[0] === 'issue' && args[1] === 'create') return { ok: true, stdout: 'https://github.com/o/r/issues/12\n' };
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(sampleReport(), { dryRun: false, repo: 'owner/repo' });
    assert.equal(res.ok, true, res.error ?? JSON.stringify(res.errors ?? []));
  } finally {
    setGhRunner(prev);
  }
  assert.ok(lists >= 2, 'the failed read must be attempted again');
  // The settle after a blind view may add its own pause, so pin only the retry's first backoff step.
  assert.equal(sleeps[0], 500, 'the retry waits with the first backoff step');
});

test('a failing create is re-checked, then the run continues with the other facets', () => {
  // Two facets: the first create fails with a 504 and the issue really is absent, the second must
  // still be filed. ok:false reports the loss without throwing the rest of the sweep away.
  const report = {
    repo: { gitRemote: null },
    facets: [
      {
        id: 'aaa-first',
        title: 'First',
        category: 'ci',
        level: 'core',
        severity: 'medium',
        status: 'fail',
        checks: [{ id: 'a', status: 'fail', message: 'm', fix: 'f' }],
      },
      {
        id: 'zzz-second',
        title: 'Second',
        category: 'ci',
        level: 'core',
        severity: 'medium',
        status: 'fail',
        checks: [{ id: 'b', status: 'fail', message: 'm', fix: 'f' }],
      },
    ],
  };
  const calls = [];
  const logs = [];
  let created = 0;
  const prev = setGhRunner((args) => {
    calls.push(args.join(' '));
    if (args[0] === 'issue' && args[1] === 'list') return { ok: true, stdout: '[]' };
    if (args[0] === 'issue' && args[1] === 'create') {
      created += 1;
      if (created === 1) return { ok: false, error: 'HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)' };
      return { ok: true, stdout: 'https://github.com/o/r/issues/99\n' };
    }
    return { ok: true, stdout: '' };
  });
  try {
    const res = emitIssues(report, { dryRun: false, repo: 'owner/repo', log: (m) => logs.push(m) });
    assert.equal(res.ok, false, 'the lost facet must be reported');
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0].facet, 'aaa-first');
    assert.match(res.errors[0].error, /504/);
    assert.equal(res.created.length, 1, 'the second facet is still filed');
  } finally {
    setGhRunner(prev);
  }
  assert.equal(created, 2, 'both facets were attempted');
  assert.ok(logs.some((m) => m.startsWith('! aaa-first:')), 'the failure is logged against its facet');
  assert.ok(logs.some((m) => m.includes('zzz-second')), 'the run continued to the other facet');
});
