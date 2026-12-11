// Behaviour tests for the fleet drift report: which repositories are BEHIND the current template/shim.
// Every assertion is paired with its opposite, so the report cannot pass by always saying "current".
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { collectDrift, driftExitCode, pinFloor, renderDrift, renderDriftMd, scanRepoDrift, shimSet } from '../src/drift.mjs';
import { loadCatalog, PACKAGE_ROOT } from '../src/catalog.mjs';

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

const CURRENT = loadCatalog().manifest.catalogVersion;
const template = (name) => readFileSync(join(PACKAGE_ROOT, 'templates', 'scripts', name), 'utf8');

/** A repository whose shims match the templates and whose pin is current: NOT behind. */
function currentRepo() {
  const root = mkroot('codwen-drift-current-');
  write(root, 'scripts/codwen.mjs', template('codwen.mjs'));
  write(root, 'scripts/check-ledger.mjs', template('check-ledger.mjs'));
  write(root, 'codwen.standard.json', `${JSON.stringify({ standard: `^${CURRENT}` }, null, 2)}\n`);
  return root;
}

/** The same repository, but with a stale codwen shim and an old pin: BEHIND. */
function behindRepo() {
  const root = mkroot('codwen-drift-behind-');
  write(root, 'scripts/codwen.mjs', '#!/usr/bin/env node\n// an old copy\n');
  write(root, 'codwen.standard.json', `${JSON.stringify({ standard: '^0.1.0' }, null, 2)}\n`);
  return root;
}

test('a repository whose shims and pin match the current template is CURRENT', () => {
  const root = currentRepo();
  const r = scanRepoDrift(root, { catalogVersion: CURRENT });
  assert.equal(r.behind, false, 'an up-to-date repository must not be reported behind');
  assert.deepEqual(r.drifts, []);
});

test('a stale shim and an old pin both make a repository BEHIND', () => {
  // NON-VACUITY: the same scanner that clears currentRepo() must flag behindRepo(); a report that
  // always said "current" would pass the previous test but fail this one.
  const root = behindRepo();
  const r = scanRepoDrift(root, { catalogVersion: CURRENT });
  assert.equal(r.behind, true);
  assert.ok(r.drifts.some((d) => d.reason === 'stale-shim' && d.file === 'scripts/codwen.mjs'), 'the stale shim must be named');
  assert.ok(r.drifts.some((d) => d.reason === 'standard-pin'), 'the old pin must be named');
});

test('a shim the repository does not carry is absence, not drift', () => {
  const root = mkroot('codwen-drift-sparse-');
  write(root, 'codwen.standard.json', `${JSON.stringify({ standard: `^${CURRENT}` }, null, 2)}\n`);
  const r = scanRepoDrift(root, { catalogVersion: CURRENT });
  assert.equal(r.behind, false, 'no shims + a current pin is current');
});

test('the ledger shim is compared with __KIND__ substituted per kind', () => {
  const root = mkroot('codwen-drift-ledger-');
  write(root, 'scripts/track.mjs', template('track.mjs').replaceAll('__KIND__', 'track'));
  write(root, 'codwen.standard.json', `${JSON.stringify({ standard: `^${CURRENT}` }, null, 2)}\n`);
  assert.equal(scanRepoDrift(root, { catalogVersion: CURRENT }).behind, false, 'a correctly generated track shim is current');

  const wrong = mkroot('codwen-drift-ledger-wrong-');
  write(wrong, 'scripts/track.mjs', template('track.mjs')); // __KIND__ left literal: never generated this way
  assert.ok(
    scanRepoDrift(wrong, { catalogVersion: CURRENT }).drifts.some((d) => d.file === 'scripts/track.mjs'),
    'a track shim that still carries the raw placeholder must be drift',
  );
});

test('collectDrift counts behind and current across the roots', () => {
  const report = collectDrift({ roots: [behindRepo(), currentRepo(), currentRepo()] });
  assert.equal(report.totals.repos, 3);
  assert.equal(report.totals.behind, 1);
  assert.equal(report.totals.current, 2);
  assert.equal(report.repos[0].behind, true, 'the order of the roots is preserved');
});

test('driftExitCode is non-zero exactly when a repository is behind', () => {
  assert.equal(driftExitCode(collectDrift({ roots: [currentRepo()] })), 0);
  assert.equal(driftExitCode(collectDrift({ roots: [currentRepo(), behindRepo()] })), 1);
});

test('renderDrift names every repository and its drift, and renderDriftMd is a table', () => {
  const report = collectDrift({ roots: [behindRepo(), currentRepo()] });
  const human = renderDrift(report);
  assert.ok(human.includes('BEHIND'), 'the human form must mark the behind repository');
  assert.ok(human.includes('CURRENT'), 'the human form must mark the current repository');
  assert.ok(human.includes('scripts/codwen.mjs'), 'the drifting file must be named');

  const md = renderDriftMd(report);
  assert.ok(md.includes('| repository | onboarded | verdict | drift |'), 'the Markdown form must be a table');
  assert.ok(md.includes('**behind**'), 'the Markdown form must mark the behind repository');
});

test('pinFloor reads the common range shapes and reports the lowest bound', () => {
  assert.deepEqual(pinFloor('^1.9.0'), { major: 1, minor: 9, patch: 0, raw: '1.9.0' });
  assert.deepEqual(pinFloor('~1.5.0'), { major: 1, minor: 5, patch: 0, raw: '1.5.0' });
  assert.equal(pinFloor('*'), null);
  assert.equal(pinFloor(undefined), null);
  assert.deepEqual(pinFloor('>=1.0.0 <2.0.0'), { major: 1, minor: 0, patch: 0, raw: '1.0.0' });
});

test('shimSet covers the named shims the task calls out', () => {
  const files = shimSet().map((s) => s.file);
  for (const f of ['scripts/codwen.mjs', 'scripts/track.mjs', 'scripts/check-ledger.mjs', 'scripts/verify-provenance.mjs']) {
    assert.ok(files.includes(f), `${f} must be in the shim set`);
  }
});
