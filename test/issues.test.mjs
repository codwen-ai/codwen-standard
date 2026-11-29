// Behaviour tests for the `issues` reporter. The report object is built by hand so the test pins
// the exact rendering contract without running the catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { emitIssues, facetMarker, setGhRunner } from '../src/issues.mjs';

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
  assert.ok(issue.body.includes('| check | what is missing | fix |'));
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
