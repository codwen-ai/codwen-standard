// Tests for src/catalog.mjs.
//
// The shipped catalog is only ever READ. The broken catalogs the validator tests need are built by
// copying the real catalog into a temp directory and mutating exactly one file there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCatalog, validateCatalog, resolveProfile, CATALOG_DIR } from '../src/catalog.mjs';

// NO LITTER: every temp root created here is removed once the file's tests are done.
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
  const dst = join(dir, 'catalog');
  cpSync(CATALOG_DIR, dst, { recursive: true });
  return dst;
}
function mutateJson(file, fn) {
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  fn(doc);
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}
const DOTTED = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

test('loadCatalog: every facet file on disk is loaded, all unique and dotted', () => {
  // The count is derived from the catalog directory, not hard-coded, so adding a facet never breaks
  // the suite. Mutation: silently dropping a facet in loadCatalog makes the loaded count smaller
  // than the file count and fails here; a relaxed id shape fails on the DOTTED check.
  const catalog = loadCatalog();
  const facetFiles = readdirSync(join(CATALOG_DIR, 'facets')).filter((f) => f.endsWith('.json'));
  const profileFiles = readdirSync(join(CATALOG_DIR, 'profiles')).filter((f) => f.endsWith('.json'));
  assert.equal(catalog.facets.length, facetFiles.length);
  assert.equal(Object.keys(catalog.profiles).length, profileFiles.length);
  assert.ok(catalog.facets.length >= 40, 'the shipped catalog is expected to carry the full facet set');

  const ids = catalog.facets.map((f) => f.id);
  for (const id of ids) assert.ok(DOTTED.test(id), `facet id not dotted lowercase: ${id}`);
  assert.equal(new Set(ids).size, ids.length, 'facet ids must be unique');
});

test('loadCatalog: every facet id a profile names actually exists', () => {
  // Mutation: a profile pointing at a removed/renamed facet leaves a dangling reference here.
  const catalog = loadCatalog();
  const known = new Set(catalog.facets.map((f) => f.id));
  for (const [name, p] of Object.entries(catalog.profiles)) {
    for (const id of Object.keys(p.facets ?? {})) {
      assert.ok(known.has(id), `profile ${name} references unknown facet ${id}`);
    }
  }
});

test('validateCatalog: the shipped catalog is valid', () => {
  // Mutation: any structural break in the shipped data (bad type, missing message, bad id) fails.
  const res = validateCatalog(loadCatalog());
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
  assert.deepEqual(res.errors, []);
});

test('validateCatalog: rejects a facet id that is not dotted lowercase', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'facets', 'config.env.json'), (d) => {
    d.id = 'config'; // no dot -> violates ^...\\....$
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /id must be dotted lowercase/.test(e)), res.errors.join('; '));
});

test('validateCatalog: rejects a duplicate check id inside one facet', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'facets', 'config.env.json'), (d) => {
    d.checks.push({ ...d.checks[0] }); // reuse the first check's id
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /duplicate check id/.test(e)), res.errors.join('; '));
});

test('validateCatalog: rejects an unknown check type', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'facets', 'config.env.json'), (d) => {
    d.checks[0].type = 'bogus-type';
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => /unknown check type "bogus-type"/.test(e)),
    res.errors.join('; '),
  );
});

test('validateCatalog: rejects a check with no message', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'facets', 'config.env.json'), (d) => {
    delete d.checks[0].message;
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /"message" is required/.test(e)), res.errors.join('; '));
});

test('validateCatalog: rejects a custom-script check with no cmd', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'facets', 'config.env.json'), (d) => {
    // Turn a file-exists check into a custom-script check without giving it a command.
    d.checks[0] = { id: 'env-example', type: 'custom-script', message: 'm' };
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /custom-script needs "cmd"/.test(e)), res.errors.join('; '));
});

test('validateCatalog: rejects a profile that extends an unknown profile', () => {
  const dir = copyCatalog();
  mutateJson(join(dir, 'profiles', 'core.json'), (d) => {
    d.extends = ['does-not-exist'];
  });
  const res = validateCatalog(loadCatalog(dir));
  assert.equal(res.ok, false);
  assert.ok(
    res.errors.some((e) => /extends unknown profile does-not-exist/.test(e)),
    res.errors.join('; '),
  );
});

test('resolveProfile: follows extends and unions surfaces', () => {
  // Mutation: not walking `extends` would drop the core facets from the web profile.
  const catalog = loadCatalog();
  const web = resolveProfile(catalog, 'web');
  assert.deepEqual(web.missing, []);
  assert.equal(web.facets['repo.hygiene'], 'core'); // from core
  assert.equal(web.facets['web.app-shell'], 'core'); // from web
  assert.ok(web.surfaces.includes('*')); // from core
  assert.ok(web.surfaces.includes('web')); // from web
});

test('resolveProfile: a facet keeps the HIGHEST level across the chain', () => {
  // observability.health is "recommended" in core but "core" in service; core wins.
  // Mutation: letting a parent override a child (or comparing levels backwards) flips this.
  const catalog = loadCatalog();
  assert.equal(resolveProfile(catalog, 'core').facets['observability.health'], 'recommended');
  assert.equal(resolveProfile(catalog, 'service').facets['observability.health'], 'core');
  assert.equal(resolveProfile(catalog, 'service').facets['api.contract'], 'core');
  assert.equal(resolveProfile(catalog, 'service').facets['legal.baseline'], 'advanced'); // inherited from core
});

test('resolveProfile: fails closed on an unknown profile name', () => {
  const r = resolveProfile(loadCatalog(), 'no-such-profile');
  assert.deepEqual(r.missing, ['no-such-profile']);
  assert.deepEqual(r.facets, {});
});

test('resolveProfile: highest level wins in a synthetic three-level chain', () => {
  // Mutation: if mergeLevels preferred the parent, `f` would stay the first-seen (weakest) level.
  const catalog = {
    profiles: {
      base: { id: 'base', extends: [], facets: { f: 'advanced' } },
      mid: { id: 'mid', extends: ['base'], facets: { f: 'recommended' } },
      top: { id: 'top', extends: ['mid'], facets: { f: 'core' } },
    },
  };
  assert.equal(resolveProfile(catalog, 'base').facets.f, 'advanced');
  assert.equal(resolveProfile(catalog, 'mid').facets.f, 'recommended');
  assert.equal(resolveProfile(catalog, 'top').facets.f, 'core');
});
