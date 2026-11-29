// Tests for src/checks.mjs and the enforcement ladder in src/run.mjs.
//
// Fixture repositories are built under the OS temp directory and removed in test.after (NO LITTER).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runCheck } from '../src/checks.mjs';
import { createGlobber, buildFileList } from '../src/glob.mjs';
import { runStandard } from '../src/run.mjs';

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

/** Build the shared check fixture: a small repo with a package.json, text, json and an unparseable file. */
async function fixture() {
  const root = mkroot('codwen-eng-');
  write(root, 'package.json', `${JSON.stringify({ name: 'fx', dependencies: { zod: '^4.0.0' }, scripts: { build: 'echo hi' } }, null, 2)}\n`);
  write(root, 'present.txt', 'hello\n');
  write(root, 'notes.txt', 'line\n');
  write(root, 'readme.md', 'TODO: write docs\n');
  write(root, 'data.json', `${JSON.stringify({ a: { b: 42 }, name: 'alpha' }, null, 2)}\n`);
  write(root, 'bad.json', '{ not json');
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });
  return { root, glob, ctx: { root, glob } };
}

/** Build a fixture with a turbo.json and one workflow file, then run the cache check. */
async function cacheFixture(workflow) {
  const root = mkroot('codwen-cache-');
  write(root, 'turbo.json', '{}\n');
  write(root, '.github/workflows/ci.yml', workflow);
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });
  return runCheck({ id: 'c', type: 'cache-configured', message: 'no remote cache' }, { root, glob });
}

test('cache-configured: actions/cache or TURBO_TOKEN is a pass', async () => {
  assert.equal((await cacheFixture('steps:\n  - uses: actions/cache@v4\n')).status, 'pass');
  assert.equal((await cacheFixture('env:\n  TURBO_TOKEN: ${{ secrets.X }}\n')).status, 'pass');
});

test('cache-configured: a reusable workflow is info, never a failure', async () => {
  // The money shape: the cache lives inside `uses: org/repo/.github/workflows/node-ci.yml`, which this
  // repo's tree cannot see. Reporting that as a failure is a lie, so it is `info`.
  const res = await cacheFixture('jobs:\n  node:\n    uses: dragos-catalin/workflows/.github/workflows/node-ci.yml@v1\n');
  assert.equal(res.status, 'info');
  assert.match(res.message, /reusable workflow/i);
});

test('cache-configured: a deliberate cold-run opt-out is info, never a failure', async () => {
  // The caelia shape: `CAELIA_VERIFY_NO_CACHE: '1'` means the owner wants a cold run on purpose.
  const res = await cacheFixture('env:\n  CAELIA_VERIFY_NO_CACHE: "1"\n');
  assert.equal(res.status, 'info');
  assert.match(res.message, /deliberate cold-run/i);
});

test('cache-configured: no pipeline at all is info, and a pipeline with no cache is a failure', async () => {
  const bare = mkroot('codwen-nocache-');
  write(bare, 'package.json', '{}\n');
  const files = await buildFileList(bare);
  const glob = createGlobber(bare, { files });
  const res = await runCheck({ id: 'c', type: 'cache-configured', message: 'no remote cache' }, { root: bare, glob });
  assert.equal(res.status, 'info', 'a repo with no turbo/nx has nothing to cache remotely');

  assert.equal((await cacheFixture('steps:\n  - run: pnpm build\n')).status, 'fail', 'a turbo pipeline with no cache is a real failure');
});

test('file-exists: anyOf passes when any listed path is present', async () => {
  // Mutation: requiring ALL anyOf entries (instead of any) makes this fail.
  const { ctx } = await fixture();
  const ok = await runCheck({ id: 'c', type: 'file-exists', anyOf: ['present.txt', 'absent.txt'], message: 'm' }, ctx);
  assert.equal(ok.status, 'pass');
  const bad = await runCheck({ id: 'c', type: 'file-exists', anyOf: ['absent.txt', 'also-absent.txt'], message: 'm' }, ctx);
  assert.equal(bad.status, 'fail');
});

test('file-exists: allOf passes only when every listed path is present', async () => {
  // Mutation: treating allOf as "any" lets the negative case pass.
  const { ctx } = await fixture();
  const ok = await runCheck({ id: 'c', type: 'file-exists', allOf: ['present.txt', 'package.json'], message: 'm' }, ctx);
  assert.equal(ok.status, 'pass');
  const bad = await runCheck({ id: 'c', type: 'file-exists', allOf: ['present.txt', 'absent.txt'], message: 'm' }, ctx);
  assert.equal(bad.status, 'fail');
});

test('file-absent: passes when the path is missing, fails when it exists', async () => {
  // Mutation: inverting the branch flips both cases.
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'file-absent', path: 'absent.txt', message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'file-absent', path: 'present.txt', message: 'm' }, ctx)).status, 'fail');
});

test('json-pointer: exists true/false against a real JSON document', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/a/b', exists: true, message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/x/y', exists: true, message: 'm' }, ctx)).status, 'fail');
});

test('json-pointer: equals compares values structurally', async () => {
  // Mutation: comparing with === on a re-parsed value or ignoring `equals` flips the negative case.
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/a/b', equals: 42, message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/a/b', equals: 43, message: 'm' }, ctx)).status, 'fail');
});

test('json-pointer: matches applies the regex to the stringified value', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/name', matches: '^al', message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'json-pointer', file: 'data.json', pointer: '/name', matches: '^zz', message: 'm' }, ctx)).status, 'fail');
});

test('json-pointer: unparseable and missing files fail with a message', async () => {
  const { ctx } = await fixture();
  const unparseable = await runCheck({ id: 'c', type: 'json-pointer', file: 'bad.json', pointer: '/a', exists: true, message: 'm' }, ctx);
  assert.equal(unparseable.status, 'fail');
  assert.match(unparseable.message, /not valid JSON/);
  const missing = await runCheck({ id: 'c', type: 'json-pointer', file: 'nope.json', pointer: '/a', exists: true, message: 'm' }, ctx);
  assert.equal(missing.status, 'fail');
  assert.match(missing.message, /not found/);
});

test('dep-present: passes when any requested dependency is declared', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'dep-present', manifest: 'package.json', deps: ['zod'], message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'dep-present', manifest: 'package.json', deps: ['react'], message: 'm' }, ctx)).status, 'fail');
});

test('script-present: passes when the named script exists', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'script-present', manifest: 'package.json', script: 'build', message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'script-present', manifest: 'package.json', script: 'deploy', message: 'm' }, ctx)).status, 'fail');
});

test('text-match: any mode passes on the first match and fails with none', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.md'], pattern: 'TODO', mode: 'any', message: 'm' }, ctx)).status, 'pass');
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.md'], pattern: 'NOPE_NO_MATCH', mode: 'any', message: 'm' }, ctx)).status, 'fail');
});

test('text-match: none mode fails on the first match and passes with none', async () => {
  const { ctx } = await fixture();
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.md'], pattern: 'TODO', mode: 'none', message: 'm' }, ctx)).status, 'fail');
  // only one .md file -> the scan is complete, so a clean "none" scan is a real pass, not "info".
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.md'], pattern: 'ZZZ_NO_MATCH', mode: 'none', message: 'm' }, ctx)).status, 'pass');
});

test('text-match: all mode requires every candidate to match', async () => {
  // Mutation: treating "all" as "any" lets the partial-match case pass.
  const { ctx } = await fixture();
  // "l" appears in both present.txt and notes.txt
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.txt'], pattern: 'l', mode: 'all', message: 'm' }, ctx)).status, 'pass');
  // "hello" appears only in present.txt
  assert.equal((await runCheck({ id: 'c', type: 'text-match', globs: ['**/*.txt'], pattern: 'hello', mode: 'all', message: 'm' }, ctx)).status, 'fail');
});

test('text-match: a TRUNCATED none scan reports info, never pass', async () => {
  // The cap is 150 candidate files. With 155 candidates the scan is sampled, so a "none" check must
  // not claim a pass. Mutation: dropping the `truncated` guard returns 'pass' here (the property
  // this test is named for is exactly that guard).
  const root = mkroot('codwen-cap-');
  for (let i = 0; i < 155; i++) write(root, `logs/f${String(i).padStart(3, '0')}.log`, 'nothing interesting\n');
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });
  const res = await runCheck(
    { id: 'cap', type: 'text-match', globs: ['**/*.log'], pattern: 'ZZZ_NO_MATCH', mode: 'none', message: 'no match expected' },
    { root, glob },
  );
  assert.equal(res.status, 'info');
  assert.match(res.message, /inconclusive/);
  assert.match(res.message, /150 of 155 file\(s\)/);
});

// --- Enforcement ladder + waivers + summary, via runStandard with a synthetic catalog ------------

function projectFor(root, standard = {}) {
  return { root, slug: 'fx', name: 'fx', kind: 'repo', profiles: ['core'], surfaces: ['*'], standard, errors: [] };
}

function catalogWithOneFailingCheck(checkId = 'gate') {
  const facet = {
    id: 'fx.one',
    title: 'Fx one',
    summary: 's',
    severity: 'high',
    level: 'core',
    appliesTo: { kinds: ['*'] },
    checks: [{ id: checkId, type: 'file-exists', anyOf: ['definitely-missing-codwen.txt'], message: 'missing', level: 'core' }],
  };
  return {
    manifest: { catalogVersion: '1.0.0' },
    facets: [facet],
    profiles: { core: { id: 'core', extends: [], surfaces: ['*'], facets: { 'fx.one': 'core' } } },
    byId: new Map([[facet.id, facet]]),
  };
}

/** One facet gated on a workspace marker and one ungated, so a gate can be told from a global off. */
function catalogWithShapeGate() {
  const mk = (id, whenFiles) => ({
    id,
    title: id,
    summary: 's',
    severity: 'high',
    level: 'core',
    appliesTo: whenFiles ? { kinds: ['*'], whenFiles } : { kinds: ['*'] },
    checks: [
      { id: 'gate', type: 'file-exists', anyOf: ['definitely-missing-codwen.txt'], message: 'missing', level: 'core' },
    ],
  });
  const gated = mk('fx.gated', ['pnpm-workspace.yaml']);
  const plain = mk('fx.plain');
  return {
    manifest: { catalogVersion: '1.0.0' },
    facets: [gated, plain],
    profiles: {
      core: { id: 'core', extends: [], surfaces: ['*'], facets: { 'fx.gated': 'core', 'fx.plain': 'core' } },
    },
    byId: new Map([
      [gated.id, gated],
      [plain.id, plain],
    ]),
  };
}

test('shape gate: a facet gated on a repository marker is SKIPPED with its reason, never counted as a pass', async () => {
  // Two mutations this pins: ignoring `whenFiles` makes the gated facet RUN (so its failing check
  // appears), and reporting a skip as a pass makes `pass` move without evidence.
  const root = mkroot('codwen-shape-');
  write(root, 'package.json', '{}\n'); // a plain repository: no workspace marker
  const project = projectFor(root);
  const catalog = catalogWithShapeGate();

  const without = await runStandard({ root, project, catalog, fileList: [], all: true });
  const gated = without.facets.find((f) => f.id === 'fx.gated');
  assert.equal(gated.status, 'skip');
  assert.match(gated.note, /not applicable: none of pnpm-workspace\.yaml/);
  assert.equal(gated.checks.length, 0, 'a skipped facet runs no checks');
  // The ungated facet still ran: the gate is per facet, not a global switch.
  const plain = without.facets.find((f) => f.id === 'fx.plain');
  assert.notEqual(plain.status, 'skip');
  assert.equal(plain.checks[0].status, 'fail');

  // With the marker present the same facet applies and runs its check.
  write(root, 'pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
  const withMarker = await runStandard({ root, project, catalog, fileList: [], all: true });
  const nowGated = withMarker.facets.find((f) => f.id === 'fx.gated');
  assert.notEqual(nowGated.status, 'skip');
  assert.equal(nowGated.checks[0].status, 'fail');
});

test('ladder: warn never blocks', async () => {
  // Mutation: treating the default as "error" makes blocking non-zero here.
  const root = mkroot('codwen-ladder-warn-');
  const report = await runStandard({ root, project: projectFor(root), catalog: catalogWithOneFailingCheck(), fileList: [] });
  assert.equal(report.summary.blocking, 0);
  assert.equal(report.facets[0].enforce, 'warn');
  assert.equal(report.facets[0].checks[0].status, 'fail');
  assert.equal(report.facets[0].checks[0].blocking, false);
});

test('ladder: error blocks on a failure', async () => {
  const root = mkroot('codwen-ladder-error-');
  const standard = { facets: { 'fx.one': { enforce: 'error' } } };
  const report = await runStandard({ root, project: projectFor(root, standard), catalog: catalogWithOneFailingCheck(), fileList: [] });
  assert.ok(report.summary.blocking > 0);
  assert.equal(report.facets[0].checks[0].blocking, true);
});

test('ladder: new blocks only failures not in the baseline', async () => {
  // Mutation: ignoring the baseline (blocking everything under "new") fails the first assertion.
  const root = mkroot('codwen-ladder-new-');
  const catalog = catalogWithOneFailingCheck('gate');

  const withoutBaseline = await runStandard({
    root,
    project: projectFor(root, { facets: { 'fx.one': { enforce: 'new' } } }),
    catalog,
    fileList: [],
  });
  assert.ok(withoutBaseline.summary.blocking > 0);

  const withBaseline = await runStandard({
    root,
    project: projectFor(root, { facets: { 'fx.one': { enforce: 'new' } }, baseline: { 'fx.one': ['gate'] } }),
    catalog,
    fileList: [],
  });
  assert.equal(withBaseline.summary.blocking, 0);
  assert.equal(withBaseline.facets[0].checks[0].baselined, true);
});

test('ladder: --strict turns a warning into a blocking failure', async () => {
  // Mutation: ignoring the `strict` flag leaves blocking at 0 under warn.
  const root = mkroot('codwen-ladder-strict-');
  const report = await runStandard({ root, project: projectFor(root), catalog: catalogWithOneFailingCheck(), strict: true, fileList: [] });
  assert.ok(report.summary.blocking > 0);
  assert.equal(report.facets[0].checks[0].blocking, true);
});

test('waivers: an expired waiver does not suppress the failure and is counted', async () => {
  // Mutation: removing the `until >= today` guard waives the check and blocking/expired both go 0.
  const root = mkroot('codwen-waiver-exp-');
  const standard = { facets: { 'fx.one': { waivers: [{ check: 'gate', until: '2000-01-01', reason: 'stale' }] } } };
  const report = await runStandard({ root, project: projectFor(root, standard), catalog: catalogWithOneFailingCheck(), fileList: [] });
  const check = report.facets[0].checks[0];
  assert.equal(check.status, 'fail');
  assert.equal(check.waiverExpired, true);
  assert.equal(report.summary.expiredWaivers, 1);
  assert.equal(report.summary.waived, 0);
});

test('waivers: a live waiver suppresses the failure', async () => {
  const root = mkroot('codwen-waiver-live-');
  const standard = { facets: { 'fx.one': { waivers: [{ check: 'gate', until: '2999-12-31', reason: 'agreed' }] } } };
  const report = await runStandard({ root, project: projectFor(root, standard), catalog: catalogWithOneFailingCheck(), fileList: [] });
  assert.equal(report.facets[0].checks[0].status, 'waived');
  assert.equal(report.summary.waived, 1);
  assert.equal(report.summary.blocking, 0);
});

test('summary: the per-status counters partition every check in the report', async () => {
  // Mutation: mislabelling a status (e.g. pushing "skip" as "disabled") makes the sum diverge from
  // the number of checks actually present.
  const root = mkroot('codwen-summary-');
  write(root, 'present.txt', 'x');

  const facetAll = {
    id: 'fx.all',
    title: 'All',
    summary: 's',
    severity: 'high',
    level: 'core',
    appliesTo: { kinds: ['*'] },
    checks: [
      { id: 'ok', type: 'file-exists', anyOf: ['present.txt'], message: 'm', level: 'core' },
      { id: 'gate', type: 'file-exists', anyOf: ['missing-xyz.txt'], message: 'm', level: 'core' },
      { id: 'deep', type: 'custom-script', cmd: 'node -e ""', message: 'm', level: 'core' },
    ],
  };
  const facetOther = {
    id: 'fx.other',
    title: 'Other',
    summary: 's',
    severity: 'high',
    level: 'core',
    appliesTo: { kinds: ['*'] },
    checks: [
      { id: 'gate2', type: 'file-exists', anyOf: ['missing-xyz.txt'], message: 'm', level: 'core' },
      { id: 'gate3', type: 'file-exists', anyOf: ['missing-xyz.txt'], message: 'm', level: 'core' },
    ],
  };
  const catalog = {
    manifest: { catalogVersion: '1.0.0' },
    facets: [facetAll, facetOther],
    profiles: { core: { id: 'core', extends: [], surfaces: ['*'], facets: { 'fx.all': 'core', 'fx.other': 'core' } } },
    byId: new Map([facetAll, facetOther].map((f) => [f.id, f])),
  };
  const standard = {
    facets: { 'fx.other': { off: ['gate2'], waivers: [{ check: 'gate3', until: '2999-12-31', reason: 'agreed' }] } },
  };

  const report = await runStandard({ root, project: projectFor(root, standard), catalog, fileList: ['present.txt'] });
  const s = report.summary;
  const total = report.facets.flatMap((f) => f.checks).length;
  assert.equal(total, 5);
  assert.equal(s.pass, 1);
  assert.equal(s.fail, 1);
  assert.equal(s.skip, 1); // the deep custom-script check, skipped without --deep
  assert.equal(s.disabled, 1); // gate2, off by override
  assert.equal(s.waived, 1); // gate3, live waiver
  assert.equal(s.info, 0);
  assert.equal(s.pass + s.fail + s.info + s.skip + s.disabled + s.waived, total);
});
