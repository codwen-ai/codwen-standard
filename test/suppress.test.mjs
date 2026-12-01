// Tests for machine codes and explicit suppression (src/suppress.mjs, wired through src/run.mjs).
//
// The contract this file defends:
//   - every check has a STABLE code (declared or derived), and two checks may never share one;
//   - a finding is suppressed only by a REASONED declaration, and the suppression is REPORTED
//     (`suppressed`, counted in the summary), never hidden;
//   - a suppression with no reason, an unknown code, or a non-suppressible target is itself a finding;
//   - inline markers are file- and line-scoped (a marker far from the finding does not apply).
//
// A tiny synthetic catalog is built in a temp dir so the shipped data is never touched and the
// behaviour (not one facet's keywords) is what is under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { loadCatalog, validateCatalog } from '../src/catalog.mjs';
import { runStandard } from '../src/run.mjs';
import { buildFileList } from '../src/glob.mjs';
import { CODE_RE, deriveCode, codeOf, collectSuppressions } from '../src/suppress.mjs';

const roots = [];
function mkroot(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
function write(root, rel, text = '') {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
test.after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

// Assemble the marker at runtime so this test file's OWN source never contains a literal marker
// (the checker scans this repository too, and a bare marker here would be read as a real, malformed
// suppression and reported by our own self-check).
const MARK = 'codwen-standard' + ': allow';

// A two-check facet: `present` (mode any, no evidence when it fails -> only a manifest suppression can
// reach it) and `forbidden` (mode none, evidence carries file:line -> an inline marker can reach it).
const DEMO_FACET = {
  id: 'demo.thing',
  title: 'Demo',
  summary: 'a demo facet',
  level: 'recommended',
  severity: 'high',
  appliesTo: { kinds: ['*'], surfaces: ['*'] },
  checks: [
    {
      id: 'present',
      type: 'text-match',
      globs: ['notes.txt'],
      pattern: 'MARK',
      mode: 'any',
      message: 'MARK is missing',
      fix: 'add MARK',
    },
    {
      id: 'forbidden',
      type: 'text-match',
      globs: ['**/*.txt'],
      pattern: 'BAD',
      mode: 'none',
      message: 'BAD is present',
      fix: 'remove BAD',
    },
  ],
};

function demoCatalog({ suppressible } = {}) {
  const dir = mkroot('codwen-cat-');
  write(dir, 'catalog.json', `${JSON.stringify({ name: 'demo', apiVersion: 'standard.codwen.com/v1', catalogVersion: '9.9.9', schemaVersion: 1 }, null, 2)}\n`);
  write(dir, 'facets/demo.thing.json', `${JSON.stringify({ ...DEMO_FACET, ...(suppressible === undefined ? {} : { suppressible }) }, null, 2)}\n`);
  write(dir, 'profiles/core.json', `${JSON.stringify({ id: 'core', title: 'Core', facets: { 'demo.thing': 'recommended' } }, null, 2)}\n`);
  return loadCatalog(dir);
}

async function run(root, standard, catalog) {
  const fileList = await buildFileList(root);
  const project = { root, slug: 'demo', name: 'demo', kind: 'library', profiles: ['core'], surfaces: ['*'], standard, errors: [] };
  return runStandard({ root, project, catalog, fileList });
}
const checkOf = (report, id) => report.facets.flatMap((f) => f.checks).find((c) => c.id === id);
const codeOfCheck = (catalog, checkId) => codeOf(catalog.byId.get('demo.thing'), catalog.byId.get('demo.thing').checks.find((c) => c.id === checkId));

// --- codes are stable, well-formed and unique ------------------------------------------------

test('a derived code is deterministic, well-formed, and distinct per check', () => {
  const a = deriveCode('release.environment', 'env-key');
  const b = deriveCode('release.environment', 'env-key');
  assert.equal(a, b, 'the same facet#check must always derive the same code');
  assert.match(a, CODE_RE, `a derived code must match ${CODE_RE}`);
  assert.notEqual(a, deriveCode('release.environment', 'env-enum'), 'different checks must differ');
});

test('codeOf prefers an explicit code and falls back to the derivation', () => {
  const facet = { id: 'demo.thing' };
  assert.equal(codeOf(facet, { id: 'x', code: 'CX-ENV-001' }), 'CX-ENV-001');
  assert.equal(codeOf(facet, { id: 'y' }), deriveCode('demo.thing', 'y'));
});

test('the shipped catalog pins explicit codes and has no collisions', () => {
  const res = validateCatalog(loadCatalog());
  assert.equal(res.ok, true, `unexpected catalog errors: ${res.errors.join('; ')}`);
  const facet = loadCatalog().byId.get('ops.rollout');
  assert.equal(codeOf(facet, facet.checks.find((c) => c.id === 'rollout-plan-valid')), 'CX-ROL-008');
});

test('validateCatalog refuses two checks that would share a code', () => {
  const mk = (id, code) => ({ id, title: id, summary: 's', checks: [{ id: 'c', code, type: 'manual-attest', message: 'm' }] });
  const catalog = { facets: [mk('demo.a', 'CX-DUP-001'), mk('demo.b', 'CX-DUP-001')], profiles: {} };
  const res = validateCatalog(catalog);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /CX-DUP-001 already used/.test(e)), res.errors.join('; '));
});

// --- manifest suppression --------------------------------------------------------------------

test('a reasoned manifest suppression reports the finding as suppressed, not hidden', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-');
  write(root, 'package.json', '{}\n');
  write(root, 'notes.txt', 'nothing to see\n'); // `present` fails: no MARK
  const code = codeOfCheck(catalog, 'present');
  const report = await run(root, { suppress: [{ code, reason: 'lands with the demo PR' }] }, catalog);

  const c = checkOf(report, 'present');
  assert.equal(c.status, 'suppressed', 'the finding must be reported as suppressed');
  assert.equal(c.suppressedBy, 'manifest');
  assert.match(c.suppressionReason, /demo PR/);
  assert.equal(c.blocking, false);
  assert.equal(report.summary.suppressed, 1);
  assert.equal(report.summary.fail, 0, 'a suppressed finding must not also count as a failure');
  assert.equal(report.suppressions.applied.length, 1);
  assert.equal(report.suppressions.invalid.length, 0);
});

test('MUTATION: without the suppression the same finding is a plain failure', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-bare-');
  write(root, 'package.json', '{}\n');
  write(root, 'notes.txt', 'nothing to see\n');
  const report = await run(root, {}, catalog);
  assert.equal(checkOf(report, 'present').status, 'fail');
  assert.equal(report.summary.suppressed, 0);
});

// --- a bad suppression is itself a finding ---------------------------------------------------

test('a suppression with no reason is itself a finding (CX-SUP-001) and does not apply', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-nor-');
  write(root, 'package.json', '{}\n');
  write(root, 'notes.txt', 'nothing\n');
  const code = codeOfCheck(catalog, 'present');
  const report = await run(root, { suppress: [{ code, reason: '   ' }] }, catalog);

  assert.equal(checkOf(report, 'present').status, 'fail', 'an unreasoned suppression must not hide the finding');
  const facet = report.facets.find((f) => f.id === 'standard.suppression');
  assert.ok(facet, 'the suppression hygiene facet must be reported');
  assert.ok(facet.checks.some((c) => c.code === 'CX-SUP-001'));
  assert.equal(report.summary.invalidSuppressions, 1);
  assert.equal(report.summary.suppressed, 0);
});

test('a suppression of an unknown code is reported (CX-SUP-003)', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-unk-');
  write(root, 'package.json', '{}\n');
  write(root, 'notes.txt', 'nothing\n');
  const report = await run(root, { suppress: [{ code: 'CX-ZZZ-999', reason: 'retired check' }] }, catalog);
  assert.ok(report.facets.find((f) => f.id === 'standard.suppression').checks.some((c) => c.code === 'CX-SUP-003'));
  assert.equal(report.summary.invalidSuppressions, 1);
});

test('a non-suppressible code cannot be suppressed (CX-SUP-002), and stays a failure', async () => {
  const catalog = demoCatalog({ suppressible: false });
  const root = mkroot('codwen-sup-non-');
  write(root, 'package.json', '{}\n');
  write(root, 'notes.txt', 'nothing\n');
  const code = codeOfCheck(catalog, 'present');
  const report = await run(root, { suppress: [{ code, reason: 'trying anyway' }] }, catalog);
  assert.equal(checkOf(report, 'present').status, 'fail', 'a non-suppressible finding must stay');
  assert.ok(report.facets.find((f) => f.id === 'standard.suppression').checks.some((c) => c.code === 'CX-SUP-002'));
  assert.equal(report.summary.suppressed, 0);
});

// --- inline markers, file- and line-scoped ---------------------------------------------------

test('an inline marker next to the finding suppresses it', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-inl-');
  write(root, 'package.json', '{}\n');
  const code = codeOfCheck(catalog, 'forbidden');
  write(root, 'notes.txt', `BAD token here\n// ${MARK} ${code} -- accepted for the demo\n`);

  const report = await run(root, {}, catalog);
  const c = checkOf(report, 'forbidden');
  assert.equal(c.status, 'suppressed');
  assert.equal(c.suppressedBy, 'inline');
  assert.match(c.suppressionReason, /accepted for the demo/);
});

test('MUTATION: a marker far from the finding does not suppress it', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-far-');
  write(root, 'package.json', '{}\n');
  const code = codeOfCheck(catalog, 'forbidden');
  const filler = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  write(root, 'notes.txt', `BAD token here\n${filler}\n// ${MARK} ${code} -- too far away\n`);
  const report = await run(root, {}, catalog);
  assert.equal(checkOf(report, 'forbidden').status, 'fail', 'a distant marker must not suppress');
});

test('an inline marker with no reason is a finding (CX-SUP-001)', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-inl-nor-');
  write(root, 'package.json', '{}\n');
  const code = codeOfCheck(catalog, 'forbidden');
  write(root, 'notes.txt', `BAD token here\n// ${MARK} ${code}\n`);
  const report = await run(root, {}, catalog);
  assert.equal(checkOf(report, 'forbidden').status, 'fail');
  assert.ok(report.facets.find((f) => f.id === 'standard.suppression').checks.some((c) => c.code === 'CX-SUP-001'));
});

test('collectSuppressions reads both manifest and inline declarations', async () => {
  const catalog = demoCatalog();
  const root = mkroot('codwen-sup-col-');
  write(root, 'package.json', '{}\n');
  const inlineCode = codeOfCheck(catalog, 'present');
  const manifestCode = codeOfCheck(catalog, 'forbidden');
  write(root, 'notes.txt', `// ${MARK} ${inlineCode} -- inline reason\n`);
  const fileList = await buildFileList(root);
  const reader = (await import('../src/fsread.mjs')).createFileReader(root);
  const collected = collectSuppressions({ standard: { suppress: [{ code: manifestCode, reason: 'manifest reason' }] }, catalog, fileList, reader });
  assert.ok(collected.entries.some((e) => e.source === 'manifest' && e.code === manifestCode));
  assert.ok(collected.entries.some((e) => e.source === 'inline' && e.code === inlineCode));
});
