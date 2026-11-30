// Behaviour tests for the fleet view: one verdict per repository, and the shape a dashboard reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadCatalog } from '../src/catalog.mjs';
import {
  buildPushPayload,
  CATALOG_ROW,
  collectFleet,
  DEFAULT_PUSH_URL,
  escapeHtml,
  PUSH_SEVERITIES,
  pushFleet,
  renderFleetHtml,
  renderFleetMd,
  summarise,
} from '../src/fleet.mjs';

const roots = [];
function mkroot(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
function write(root, rel, content = '') {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}
test.after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

/** A synthetic catalog with one facet and two checks, so the verdict is not a property of the shipped one. */
function catalogWith(passing) {
  const facet = {
    id: 'fx.one',
    title: 'Fx one',
    summary: 's',
    severity: 'high',
    level: 'core',
    appliesTo: { kinds: ['*'] },
    checks: [
      { id: 'present', type: 'file-exists', path: 'present.txt', message: 'missing present.txt' },
      passing ? { id: 'extra', type: 'file-exists', path: 'present.txt', message: 'x' } : { id: 'absent', type: 'file-exists', path: 'absent.txt', message: 'missing absent.txt' },
    ],
  };
  return {
    manifest: { catalogVersion: '1.0.0' },
    facets: [facet],
    profiles: { core: { id: 'core', extends: [], surfaces: ['*'], facets: { 'fx.one': 'core' } } },
    byId: new Map([[facet.id, facet]]),
  };
}

function repoWith({ passing, standardJson = true }) {
  const root = mkroot('codwen-fleet-');
  write(root, 'present.txt', 'here\n');
  write(root, 'package.json', `${JSON.stringify({ name: 'fx' }, null, 2)}\n`);
  if (standardJson) write(root, 'codwen.standard.json', `${JSON.stringify({ profiles: ['core'] }, null, 2)}\n`);
  return root;
}

test('summarise counts a report and lists only the failing facets', () => {
  const report = {
    facets: [
      { id: 'a', title: 'A', severity: 'low', status: 'pass', checks: [] },
      { id: 'b', title: 'B', severity: 'high', status: 'fail', checks: [{ id: 'x', status: 'fail', message: 'm', fix: 'f' }] },
      { id: 'c', title: 'C', severity: 'medium', status: 'info', checks: [] },
    ],
  };
  const { counts, failing } = summarise(report);
  assert.equal(counts.pass, 1);
  assert.equal(counts.fail, 1);
  assert.equal(counts.info, 1);
  assert.equal(failing.length, 1);
  assert.equal(failing[0].facet, 'b');
});

test('summarise puts the worst severity first', () => {
  const facets = ['low', 'critical', 'high', 'medium'].map((sev) => ({
    id: sev,
    title: sev,
    severity: sev,
    status: 'fail',
    checks: [{ id: 'c', status: 'fail', message: 'm' }],
  }));
  const { failing } = summarise({ facets });
  assert.deepEqual(
    failing.map((f) => f.severity),
    ['critical', 'high', 'medium', 'low'],
  );
});

test('collectFleet reports one row per repository, in the order given', async () => {
  const failing = repoWith({ passing: false });
  const passing = repoWith({ passing: true });
  const fleet = await collectFleet({ roots: [failing, passing], catalog: catalogWith(false) });
  assert.equal(fleet.repos.length, 2);
  assert.equal(fleet.repos[0].root, failing);
  assert.equal(fleet.repos[1].root, passing);
  assert.equal(fleet.totals.repos, 2);
});

test('collectFleet marks a repository without codwen.standard.json as not onboarded', async () => {
  // The row must still exist: a missing manifest is a fact, not a passing repository.
  const bare = repoWith({ passing: false, standardJson: false });
  const fleet = await collectFleet({ roots: [bare], catalog: catalogWith(false) });
  assert.equal(fleet.repos.length, 1);
  assert.equal(fleet.repos[0].standardJson, false);
});

test('collectFleet counts the failing facets by severity', async () => {
  const failing = repoWith({ passing: false });
  const fleet = await collectFleet({ roots: [failing], catalog: catalogWith(false) });
  assert.equal(fleet.totals.failing, 1);
  assert.equal(fleet.totals.bySeverity.high, 1);
  assert.equal(fleet.repos[0].ok, false);
});

test('collectFleet on an empty list is an empty report, not a crash', async () => {
  const fleet = await collectFleet({ roots: [], catalog: catalogWith(false) });
  assert.deepEqual(fleet.repos, []);
  assert.equal(fleet.totals.repos, 0);
});

test('renderFleetMd names every repository and marks the ones with findings', async () => {
  const failing = repoWith({ passing: false });
  const passing = repoWith({ passing: true });
  const fleet = await collectFleet({ roots: [failing, passing], catalog: catalogWith(false) });
  const md = renderFleetMd(fleet);
  for (const repo of fleet.repos) assert.ok(md.includes(repo.name), `the table must name ${repo.name}`);
  assert.ok(md.includes('| repository | kind | onboarded |'), 'the header must be a table');
  assert.ok(md.includes('missing absent'), 'the failing check message must appear in the detail');
});

test('renderFleetMd says how many repositories are passing', () => {
  const fleet = { generatedAt: '2026-01-01T00:00:00.000Z', repos: [], totals: { repos: 0, ok: 0, failing: 0, bySeverity: {} } };
  assert.ok(renderFleetMd(fleet).includes('0 passing'));
});

test('the shipped catalog is loadable by the fleet command', () => {
  // collectFleet defaults to loadCatalog(); this pins that the default works, independent of the CLI.
  assert.ok(loadCatalog().facets.length > 50);
});

// --- the HTML page -----------------------------------------------------------------------------

function fakeFleet(repos) {
  return {
    generatedAt: '2026-01-01T00:00:00.000Z',
    repos,
    totals: { repos: repos.length, ok: repos.filter((r) => r.ok).length, failing: repos.filter((r) => !r.ok).length, bySeverity: {} },
  };
}

const repo = (over = {}) => ({
  root: 'E:/x',
  name: 'x',
  kind: 'library',
  standardJson: true,
  profileError: false,
  ok: true,
  counts: { pass: 3, fail: 0, info: 0 },
  failing: [],
  ...over,
});

test('escapeHtml neutralises every character that can break out of markup or an attribute', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
  assert.equal(escapeHtml(`" onmouseover="x`), '&quot; onmouseover=&quot;x');
  assert.equal(escapeHtml(`it's`), 'it&#39;s');
  assert.equal(escapeHtml(undefined), '');
});

test('a hostile repository name or message cannot inject markup into the page', () => {
  // A directory name and a check message are DATA. The page is opened in a browser, so this is the one
  // place in the tool where unescaped output is executable.
  const hostile = fakeFleet([
    repo({
      name: '<img src=x onerror=alert(1)>',
      counts: { pass: 0, fail: 1, info: 0 },
      ok: false,
      failing: [
        {
          facet: 'x.y',
          severity: 'high',
          checks: [{ id: 'c', message: '</li><script>alert(2)</script>', fix: '"><b>bold</b>' }],
        },
      ],
    }),
  ]);
  const html = renderFleetHtml(hostile);
  assert.equal(html.includes('<img src=x'), false, 'the repository name must be escaped');
  assert.equal(html.includes('<script>alert(2)'), false, 'the message must be escaped');
  assert.equal(html.includes('<b>bold</b>'), false, 'the fix text must be escaped');
  assert.ok(html.includes('&lt;script&gt;alert(2)'), 'the escaped form must still be visible');
});

test('the page is self-contained: no script, no external resource', () => {
  // Opening a page about PRIVATE repositories must not tell a third party anything, and it must work
  // offline from a file:// path.
  const html = renderFleetHtml(fakeFleet([repo()]));
  assert.equal(/<script/i.test(html), false, 'no script tags');
  assert.equal(/\ssrc=/i.test(html), false, 'no src attributes');
  assert.equal(/\shref=/i.test(html), false, 'no links out');
  assert.equal(/https?:\/\//i.test(html.replace(/https:\/\/standard\.codwen\.com/g, '')), false, 'no external URLs');
  assert.ok(html.startsWith('<!doctype html>'));
});

test('the page is a real table with column headers, and one row per repository', () => {
  const html = renderFleetHtml(fakeFleet([repo({ name: 'alpha' }), repo({ name: 'beta' })]));
  assert.ok(html.includes('<html lang="en">'), 'the language must be declared');
  assert.ok((html.match(/<th scope="col">/g) ?? []).length >= 6, 'every column needs a scope');
  assert.ok((html.match(/<th scope="row">/g) ?? []).length === 2, 'one row header per repository');
  assert.ok(html.includes('alpha') && html.includes('beta'));
  assert.ok(html.includes('<caption>'), 'the table needs a caption');
});

test('a repository without findings is not given a detail section', () => {
  const html = renderFleetHtml(fakeFleet([repo({ name: 'clean' }), repo({ name: 'dirty', ok: false, counts: { pass: 0, fail: 1, info: 0 }, failing: [{ facet: 'a.b', severity: 'low', checks: [{ id: 'c', message: 'm' }] }] })]));
  assert.equal(html.includes('id="r-clean"'), false);
  assert.ok(html.includes('id="r-dirty"'));
});

test('the page says how many repositories are passing', () => {
  const html = renderFleetHtml(fakeFleet([repo({ name: 'a' })]));
  assert.ok(html.includes('<strong>1</strong> passing'));
});

test('the table sits in its own scroll box, so a narrow screen scrolls it instead of clipping it', () => {
  const html = renderFleetHtml(fakeFleet([repo()]));
  const wrapStart = html.indexOf('<div class="table-wrap">');
  const wrapEnd = html.indexOf('</div>', wrapStart);
  const tableStart = html.indexOf('<table>');
  assert.ok(wrapStart > -1 && wrapEnd > wrapStart, 'the wrapper must exist');
  assert.ok(tableStart > wrapStart && tableStart < wrapEnd, 'the table must be inside the wrapper');
  assert.ok(html.includes('overflow-x: auto'), 'the wrapper must scroll');
});

// --- the push: the document the panel ingests, and the client that sends it -------------------------
// The endpoint's zod schema is the contract. These tests pin OUR side of it, so a field renamed here
// fails here instead of being silently dropped by the route.

const iso = () => '2026-11-29T10:00:00.000Z';

test('buildPushPayload maps a fleet onto the ingest schema, field for field', () => {
  const payload = buildPushPayload({
    generatedAt: iso(),
    repos: [
      {
        root: 'E:/gh/x',
        name: 'x',
        kind: 'library',
        standardJson: true,
        profileError: false,
        ok: false,
        counts: { pass: 3, fail: 1, info: 2 },
        failing: [
          { facet: 'repo.hygiene', severity: 'high', checks: [{ id: 'absent', message: 'missing x', fix: 'add x' }] },
        ],
      },
    ],
  });
  assert.equal(payload.generatedAt, iso());
  const repo = payload.repos[0];
  assert.deepEqual(Object.keys(repo), [
    'repo',
    'root',
    'kind',
    'onboarded',
    'ok',
    'pass',
    'fail',
    'info',
    'worstSeverity',
    'failing',
  ]);
  assert.deepEqual(repo, {
    repo: 'x',
    root: 'E:/gh/x',
    kind: 'library',
    onboarded: true,
    ok: false,
    pass: 3,
    fail: 1,
    info: 2,
    worstSeverity: 'high',
    failing: [
      { facet: 'repo.hygiene', severity: 'high', checks: [{ id: 'absent', message: 'missing x', fix: 'add x' }] },
    ],
  });
});

test('the catalogue health rides as one reserved row, and only when it was asked for', () => {
  const fleet = { generatedAt: iso(), repos: [{ name: 'a', ok: true, counts: { pass: 5, fail: 0, info: 0 }, failing: [] }] };
  const audit = {
    repositories: ['a', 'b'],
    checks: 100,
    dead: [
      { facet: 'release.provenance', id: 'provenance-script', patterns: ['scripts/verify-provenance.mjs'], matched: [], matchedCount: 0 },
    ],
    partial: [],
    textChecks: 50,
    deadText: [{ facet: 'brand.identity', id: 'brand-book-imagery', pattern: 'Imagery', mode: 'any', matched: [], matchedCount: 0 }],
    inconclusiveText: [{ facet: 'config.env', id: 'env-validated' }],
    manifestChecks: 3,
    unadopted: [],
  };

  // The control: without the option there is NO reserved row, or the page would grow a phantom repository.
  const bare = buildPushPayload(fleet);
  assert.equal(bare.repos.length, 1);
  assert.ok(!bare.repos.some((r) => r.repo === CATALOG_ROW));

  const withHealth = buildPushPayload(fleet, { catalogHealth: audit });
  assert.equal(withHealth.repos.length, 2, 'the row is appended, never replacing a repository');
  const row = withHealth.repos[1];
  // No `root`: the row is about the catalogue, not a checkout, and the schema makes that field optional -
  // so it is omitted from the body rather than sent as null (the same rule the repository rows follow).
  assert.deepEqual(Object.keys(row), ['repo', 'kind', 'onboarded', 'ok', 'pass', 'fail', 'info', 'worstSeverity', 'failing']);
  assert.equal(row.repo, CATALOG_ROW);
  assert.equal(row.kind, 'catalog');
  assert.equal(row.onboarded, true);
  assert.equal(row.ok, false, 'a dead probe means the catalogue is not healthy');
  assert.equal(row.fail, 2, 'a dead glob and a dead regex are both failures');
  assert.equal(row.pass, 148, 'the probes that can still fire');
  assert.equal(row.info, 1, 'the undecided ones are counted, not silently dropped');
  assert.equal(row.worstSeverity, 'medium');
  assert.equal(row.failing.length, 1);
  assert.equal(row.failing[0].facet, 'catalog.dead-probes');
  assert.deepEqual(
    row.failing[0].checks.map((c) => c.id),
    ['dead:release.provenance#provenance-script', 'dead-text:brand.identity#brand-book-imagery'],
    'the class prefix is what lets a reader tell a wrong glob from a dead regex',
  );

  // A clean audit says so, and says nothing else: no failing facet, no severity, ok.
  const clean = buildPushPayload(fleet, { catalogHealth: { ...audit, dead: [], deadText: [], inconclusiveText: [] } });
  const healthy = clean.repos[1];
  assert.equal(healthy.ok, true);
  assert.equal(healthy.fail, 0);
  assert.equal(healthy.worstSeverity, null);
  assert.deepEqual(healthy.failing, []);
});

test('the worst severity is the harshest one, and a label the endpoint does not know becomes none', () => {
  const worstOf = (failing) =>
    buildPushPayload({ generatedAt: iso(), repos: [{ name: 'r', ok: false, counts: {}, failing }] }).repos[0]
      .worstSeverity;
  assert.equal(
    worstOf([
      { facet: 'a', severity: 'low', checks: [] },
      { facet: 'b', severity: 'critical', checks: [] },
    ]),
    'critical',
  );
  assert.equal(worstOf([{ facet: 'a', severity: 'medium', checks: [] }]), 'medium');
  // Not in the enum the route validates against: sending it would reject the WHOLE push, so it is
  // reported as "no worst severity" rather than guessed at.
  assert.equal(worstOf([{ facet: 'a', severity: 'blocker', checks: [] }]), null);
  assert.equal(worstOf([]), null);
});

test('a repository with no manifest goes out as not onboarded, and a count is always a non-negative integer', () => {
  const repo = buildPushPayload({
    generatedAt: iso(),
    repos: [{ name: 'r', ok: true, counts: { pass: '4', fail: undefined, info: -2 } }],
  }).repos[0];
  assert.equal(repo.onboarded, false);
  assert.equal(repo.pass, 4);
  assert.equal(repo.fail, 0);
  assert.equal(repo.info, 0);
  assert.equal(repo.worstSeverity, null);
  assert.deepEqual(repo.failing, []);
});

test('optional fields are dropped from the wire body instead of being sent as null', () => {
  const wire = JSON.parse(
    JSON.stringify(
      buildPushPayload({
        generatedAt: iso(),
        repos: [
          {
            name: 'r',
            ok: false,
            counts: {},
            failing: [{ facet: 'f', severity: 'low', checks: [{ id: 'c' }] }],
          },
        ],
      }),
    ),
  );
  assert.equal('root' in wire.repos[0], false, 'no root -> the key must be absent');
  assert.equal('kind' in wire.repos[0], false, 'no kind -> the key must be absent');
  assert.deepEqual(wire.repos[0].failing[0].checks[0], { id: 'c' }, 'an absent message/fix must not be null');
});

test('a long check message is truncated to the endpoint limit instead of rejecting the whole push', () => {
  const long = 'x'.repeat(700);
  const check = buildPushPayload({
    generatedAt: iso(),
    repos: [
      { name: 'r', ok: false, counts: {}, failing: [{ facet: 'f', severity: 'low', checks: [{ id: 'c', message: long, fix: long }] }] },
    ],
  }).repos[0].failing[0].checks[0];
  assert.equal(check.message.length, 600);
  assert.equal(check.fix.length, 600);
});

test('pushFleet POSTs the document with the operator key and returns the endpoint reply', async () => {
  let seen = null;
  const reply = await pushFleet(
    { generatedAt: iso(), repos: [] },
    {
      url: 'https://ai.codai.ro/v1/standard/push',
      token: 'k',
      fetch: async (url, init) => {
        seen = { url, init };
        return { ok: true, status: 200, text: async () => '{"ok":true,"repos":1,"removed":0}' };
      },
    },
  );
  assert.deepEqual(reply, { ok: true, repos: 1, removed: 0 });
  assert.equal(seen.url, 'https://ai.codai.ro/v1/standard/push');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.authorization, 'Bearer k');
  assert.equal(seen.init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen.init.body), { generatedAt: iso(), repos: [] });
  assert.ok(seen.init.signal, 'a timeout must be attached, so a hung panel cannot hang the run');
});

test('pushFleet fails loudly: a non-2xx, a missing key and a non-http url are refused', async () => {
  const payload = { generatedAt: iso(), repos: [] };
  await assert.rejects(
    () =>
      pushFleet(payload, {
        url: 'https://x/push',
        token: 'k',
        fetch: async () => ({ ok: false, status: 403, text: async () => 'forbidden' }),
      }),
    /HTTP 403 from https:\/\/x\/push - forbidden/,
    'a failed push must never look like a success, or the panel shows a stale fleet as current',
  );
  await assert.rejects(() => pushFleet(payload, { url: 'https://x/push', token: '' }), /no key/);
  await assert.rejects(
    () => pushFleet(payload, { url: 'file:///tmp/x', token: 'k' }),
    /url must be http\(s\)/,
  );
});

test('the default push target is the gateway that already serves the agentq mirror', () => {
  assert.equal(DEFAULT_PUSH_URL, 'https://ai.codai.ro/v1/standard/push');
  assert.deepEqual([...PUSH_SEVERITIES].sort(), ['critical', 'high', 'low', 'medium']);
});
