// Tests for the three facets added on 2026-11-30: the deployment-environment banner
// (`release.environment`), the staged rollout (`ops.rollout`) and the cross-surface vocabulary
// (`release.environment-parity`).
//
// These are the "keep it honest" guards. Each one is a mutation-kill: it fails if the facet is
// deleted from the catalog, if a required check is weakened or removed, if a profile stops naming
// the facet, or if the warn-by-default ladder is broken and a missing facet starts to BLOCK.
//
// The shipped catalog is only ever READ. Mutation cases copy it into a temp directory and change
// exactly one file there, so the shipped data is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadCatalog, validateCatalog, CATALOG_DIR } from '../src/catalog.mjs';
import { runStandard } from '../src/run.mjs';
import { runCheck } from '../src/checks.mjs';
import { buildFileList, createGlobber } from '../src/glob.mjs';

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
test.after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function copyCatalog() {
  const dir = tmp('codwen-cat-');
  cpSync(CATALOG_DIR, join(dir, 'catalog'), { recursive: true });
  return join(dir, 'catalog');
}
function write(root, rel, content = '') {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}

// The contract: the exact checks each facet must carry. Removing one is the "weaken a check"
// mutation this file exists to catch.
const EXPECTED_CHECKS = {
  'release.environment': ['env-key', 'env-enum', 'banner-rendered', 'banner-reviewed'],
  'ops.rollout': ['deploy-clean-tree', 'migrate-before-image', 'zero-percent-gate', 'promote-to-latest', 'revert-path', 'rollout-reviewed'],
  'release.environment-parity': ['channel-source', 'env-parity-reviewed'],
};
const NEW_FACETS = Object.keys(EXPECTED_CHECKS);

/** The facets a catalog must name, and one profile each must appear in. Deleting an entry fails. */
const REQUIRED_PROFILE_MEMBERSHIP = {
  'release.environment': ['web', 'desktop', 'mobile'],
  'release.environment-parity': ['web', 'desktop', 'mobile', 'service'],
  'ops.rollout': ['web', 'service'],
};

function missingRequiredChecks(catalog) {
  const out = [];
  for (const id of NEW_FACETS) {
    const facet = catalog.facets.find((f) => f.id === id);
    if (!facet) {
      out.push(`${id}: facet missing`);
      continue;
    }
    const have = new Set((facet.checks ?? []).map((c) => c.id));
    for (const want of EXPECTED_CHECKS[id]) if (!have.has(want)) out.push(`${id}#${want}`);
  }
  return out;
}

// --- the shipped catalog carries the three facets, intact -------------------------------------

test('the three new facets are present, valid and carry every required check', () => {
  const catalog = loadCatalog();
  // Mutation: deleting a facet file, or a check inside it, fails here.
  assert.deepEqual(missingRequiredChecks(catalog), [], 'a required facet or check is missing');
  for (const id of NEW_FACETS) {
    const facet = catalog.byId.get(id);
    assert.ok(facet, `${id} must load from the shipped catalog`);
    assert.equal(facet.__category, id.split('.')[0]);
  }
});

test('the shipped catalog (with the new facets) validates', () => {
  // Mutation: any structural break in a new facet (bad type, missing message, bad pattern) fails.
  const res = validateCatalog(loadCatalog());
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
});

test('every new check id is a usable suppression key', () => {
  // The suppression key of a check IS its id (facet `off:[id]`, a `waivers[].check`, or the facet
  // `enforce:"off"`). A check whose id does not match the schema pattern could never be named.
  const catalog = loadCatalog();
  for (const id of NEW_FACETS) {
    for (const c of catalog.byId.get(id).checks) {
      assert.match(c.id, /^[a-z][a-z0-9-]*$/, `${id}#${c.id} is not a valid suppression key`);
    }
  }
});

test('every text-match pattern in the new facets compiles', () => {
  // Mutation: a broken pattern makes its check fail forever (and files an unclosable issue).
  const catalog = loadCatalog();
  for (const id of NEW_FACETS) {
    for (const c of catalog.byId.get(id).checks) {
      if (c.type !== 'text-match') continue;
      assert.doesNotThrow(() => new RegExp(c.pattern, c.flags ?? ''), `${id}#${c.id} pattern must compile`);
    }
  }
});

test('each new facet is named by the profiles whose surfaces it targets', () => {
  const catalog = loadCatalog();
  for (const [facetId, profiles] of Object.entries(REQUIRED_PROFILE_MEMBERSHIP)) {
    for (const name of profiles) {
      const entry = catalog.profiles[name]?.facets?.[facetId];
      assert.ok(entry, `profile ${name} must name ${facetId} (got ${JSON.stringify(entry)})`);
    }
  }
});

test('the catalogVersion was advanced for the new facets', () => {
  // Content changed, so the versioned definition must move: a project pinning the old catalog would
  // otherwise never see the new facets. 1.7.0 > the 1.6.0 the three facets were added on top of.
  const { manifest } = loadCatalog();
  const [major, minor] = manifest.catalogVersion.split('.').map(Number);
  assert.ok(major > 1 || minor >= 7, `catalogVersion must be >= 1.7.0, saw ${manifest.catalogVersion}`);
});

// --- the mutation kill: removing a facet from the catalog must break validation ---------------

test('MUTATION: deleting a new facet file makes the catalog invalid', () => {
  // The profiles still name the facet, so validateCatalog must report the dangling reference - this is
  // the "removing a facet must fail something" kill. It also proves the load is not a no-op.
  const dir = copyCatalog();
  const target = join(dir, 'facets', 'ops.rollout.json');
  rmSync(target);
  const catalog = loadCatalog(dir);
  assert.equal(catalog.facets.length, loadCatalog().facets.length - 1, 'loadCatalog must drop the deleted facet');
  const res = validateCatalog(catalog);
  assert.equal(res.ok, false, 'a catalog whose profile names a deleted facet must not validate');
  assert.ok(
    res.errors.some((e) => e.includes('unknown facet ops.rollout')),
    `expected a dangling-reference error, saw: ${res.errors.join('; ')}`,
  );
});

test('MUTATION: weakening a new facet (deleting a required check) is caught by the contract', () => {
  // A check deletion is structurally valid, so validateCatalog alone would NOT catch it - this is why
  // the explicit contract above exists. Prove the contract actually detects the removal.
  const dir = copyCatalog();
  const file = join(dir, 'facets', 'ops.rollout.json');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  doc.checks = doc.checks.filter((c) => c.id !== 'revert-path');
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  const missing = missingRequiredChecks(loadCatalog(dir));
  assert.deepEqual(missing, ['ops.rollout#revert-path'], 'the contract must name the removed check');
});

// --- behaviour: the checks pass on a real marker and fail without it (non-vacuity) -------------

async function runShipped(facetId, checkId, root) {
  const catalog = loadCatalog();
  const check = catalog.byId.get(facetId).checks.find((c) => c.id === checkId);
  return runCheck(check, { root, glob: createGlobber(root, { files: await buildFileList(root) }) });
}

test('banner-rendered passes with a badge marker and fails without one', async () => {
  const withBadge = tmp('codwen-env-');
  write(withBadge, 'package.json', '{}\n');
  write(withBadge, 'src/brand.tsx', 'export function EnvironmentBadge() { return null; }\n');
  assert.equal((await runShipped('release.environment', 'banner-rendered', withBadge)).status, 'pass');

  const without = tmp('codwen-env-bare-');
  write(without, 'package.json', '{}\n');
  write(without, 'src/brand.tsx', 'export function BrandMark() { return null; }\n');
  assert.equal((await runShipped('release.environment', 'banner-rendered', without)).status, 'fail');
});

test('env-key accepts each surface spelling of the environment key', async () => {
  for (const [rel, line] of [
    ['apps/web/lib/env.ts', 'export const ENV = process.env.NEXT_PUBLIC_CODAI_ENV;\n'],
    ['app/build.gradle.kts', 'buildConfigField("String", "CODAI_ENV", "\\"dev\\"")\n'],
    ['src-tauri/src/build_env.rs', 'pub const ENV: &str = option_env!("VITE_CODAI_ENV").unwrap_or("dev");\n'],
  ]) {
    const root = tmp('codwen-envkey-');
    write(root, 'package.json', '{}\n');
    write(root, rel, line);
    assert.equal((await runShipped('release.environment', 'env-key', root)).status, 'pass', `${rel} must satisfy env-key`);
  }
  const bare = tmp('codwen-envkey-bare-');
  write(bare, 'package.json', '{}\n');
  write(bare, 'apps/web/lib/env.ts', 'export const ENV = "prod";\n');
  assert.equal((await runShipped('release.environment', 'env-key', bare)).status, 'fail');
});

test('ops.rollout: revert-path passes with a rollback note and fails without one', async () => {
  const withPath = tmp('codwen-rollout-');
  write(withPath, 'package.json', '{}\n');
  write(withPath, 'scripts/ops/deploy.ps1', 'gcloud run services update-traffic svc --to-revisions prev=100\n');
  assert.equal((await runShipped('ops.rollout', 'revert-path', withPath)).status, 'pass');

  const bare = tmp('codwen-rollout-bare-');
  write(bare, 'package.json', '{}\n');
  write(bare, 'scripts/ops/deploy.ps1', 'gcloud run deploy svc --image x\n');
  assert.equal((await runShipped('ops.rollout', 'revert-path', bare)).status, 'fail');
});

// --- the warn-by-default ladder and its three suppression mechanisms --------------------------

function envProject(root, standard = {}) {
  return { root, slug: 'fx', name: 'fx', kind: 'product', profiles: ['web'], surfaces: ['web'], standard, errors: [] };
}
async function runEnv(root, standard) {
  return runStandard({ root, project: envProject(root, standard), facets: ['release.environment'], fileList: [] });
}
function facetOf(report, id) {
  const f = report.facets.find((x) => x.id === id);
  assert.ok(f, `${id} must be in the report`);
  return f;
}

test('a missing facet WARNS and never blocks by default', async () => {
  // The core promise: with no `enforce`, a failing facet is reported and the exit stays green.
  const root = tmp('codwen-warn-');
  write(root, 'package.json', '{}\n');
  const report = await runEnv(root, {});
  const facet = facetOf(report, 'release.environment');
  assert.equal(facet.status, 'fail');
  assert.equal(facet.enforce, 'warn');
  assert.ok(facet.checks.some((c) => c.status === 'fail'));
  assert.ok(facet.checks.every((c) => c.blocking === false), 'nothing may block under warn');
  assert.equal(report.summary.blocking, 0);
});

test('SUPPRESSION: facet `off:[checkId]` disables exactly that check', async () => {
  const root = tmp('codwen-off-');
  write(root, 'package.json', '{}\n');
  const report = await runEnv(root, { facets: { 'release.environment': { off: ['banner-rendered'] } } });
  const facet = facetOf(report, 'release.environment');
  const b = facet.checks.find((c) => c.id === 'banner-rendered');
  assert.equal(b.status, 'disabled', 'an `off` check is disabled, never a pass');
  // The sibling checks still run, so `off` is narrow.
  assert.ok(facet.checks.some((c) => c.id === 'env-key' && c.status === 'fail'));

  const catalog = loadCatalog();
  const facetIds = catalog.byId.get('release.environment').checks.map((c) => c.id);
  assert.ok(facetIds.includes('banner-rendered'), 'the suppression key must be a real check id');
});

test('SUPPRESSION: a reasoned waiver marks the check waived, not failed', async () => {
  const root = tmp('codwen-waiver-');
  write(root, 'package.json', '{}\n');
  const report = await runEnv(root, {
    facets: { 'release.environment': { waivers: [{ check: 'banner-rendered', reason: 'badge lands with the design PR', until: '2099-12-31' }] } },
  });
  const b = facetOf(report, 'release.environment').checks.find((c) => c.id === 'banner-rendered');
  assert.equal(b.status, 'waived');
  assert.match(b.message, /badge lands with the design PR/);
});

test('SUPPRESSION: enforce:"off" disables the whole facet', async () => {
  const root = tmp('codwen-enforceoff-');
  write(root, 'package.json', '{}\n');
  const report = await runEnv(root, { facets: { 'release.environment': { enforce: 'off' } } });
  const facet = facetOf(report, 'release.environment');
  assert.equal(facet.status, 'disabled');
  assert.ok(facet.checks.every((c) => c.status === 'disabled'));
});

test('ESCALATION: enforce:"error" is the one thing that blocks', async () => {
  const root = tmp('codwen-error-');
  write(root, 'package.json', '{}\n');
  const report = await runEnv(root, { facets: { 'release.environment': { enforce: 'error' } } });
  assert.ok(report.summary.blocking > 0, 'an enforced facet must block on failure');
});
