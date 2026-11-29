// Behaviour tests for the fleet view: one verdict per repository, and the shape a dashboard reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadCatalog } from '../src/catalog.mjs';
import { collectFleet, renderFleetMd, summarise } from '../src/fleet.mjs';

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
