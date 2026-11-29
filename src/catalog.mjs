// Catalog loading: the versioned, language-agnostic definition of the standard.
//
// The catalog is DATA (JSON files under catalog/). Adding a capability is a new file, not a code
// change; the runner only knows how to execute the check TYPES. That split is what makes the same
// catalog usable from any language — a port only needs to re-implement the check types.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CATALOG_DIR = join(PACKAGE_ROOT, 'catalog');
/** Where the scaffold templates live; validated here so a broken entry fails at validate, not apply. */
export const TEMPLATES_DIR = join(PACKAGE_ROOT, 'templates');
export const API_VERSION = 'standard.codwen.com/v1';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Load one catalog directory. `dir` defaults to this package's own catalog. */
export function loadCatalog(dir = CATALOG_DIR) {
  const manifest = readJson(join(dir, 'catalog.json'));
  const facetsDir = join(dir, manifest.facetsDir ?? 'facets');
  const profilesDir = join(dir, manifest.profilesDir ?? 'profiles');

  const facets = [];
  for (const f of readdirSync(facetsDir).filter((f) => f.endsWith('.json')).sort()) {
    const facet = readJson(join(facetsDir, f));
    facet.__file = join(facetsDir, f);
    facet.__category = String(facet.id ?? '').split('.')[0];
    facets.push(facet);
  }
  facets.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  const profiles = {};
  for (const f of readdirSync(profilesDir).filter((f) => f.endsWith('.json')).sort()) {
    const p = readJson(join(profilesDir, f));
    profiles[p.id] = p;
  }

  return { manifest, facets, profiles, byId: new Map(facets.map((f) => [f.id, f])), dir };
}

/** Structural validation of catalog data — used by `codwen validate` and the self-test. */
export function validateCatalog(catalog) {
  const errors = [];
  const ids = new Set();
  const CHECK_TYPES = new Set([
    'file-exists',
    'file-absent',
    'json-pointer',
    'text-match',
    'hook-scoped',
    'hook-timing',
    'cache-configured',
    'dep-present',
    'script-present',
    'manifest-field',
    'custom-script',
    'http-probe',
    'manual-attest',
  ]);
  for (const f of catalog.facets) {
    const where = f.__file?.split(/[\\/]/).slice(-2).join('/') ?? f.id;
    if (!f.id || !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(f.id)) {
      errors.push(`${where}: id must be dotted lowercase (got ${JSON.stringify(f.id)})`);
      continue;
    }
    if (ids.has(f.id)) errors.push(`${where}: duplicate facet id ${f.id}`);
    ids.add(f.id);
    for (const key of ['title', 'summary', 'checks']) {
      if (f[key] === undefined) errors.push(`${where}: missing required "${key}"`);
    }
    if (!Array.isArray(f.checks) || f.checks.length === 0) {
      errors.push(`${where}: at least one check is required`);
      continue;
    }
    const checkIds = new Set();
    for (const c of f.checks) {
      if (!c.id || !/^[a-z][a-z0-9-]*$/.test(c.id)) errors.push(`${where}: bad check id ${JSON.stringify(c.id)}`);
      if (checkIds.has(c.id)) errors.push(`${where}: duplicate check id ${c.id}`);
      checkIds.add(c.id);
      if (!CHECK_TYPES.has(c.type)) errors.push(`${where}/${c.id}: unknown check type ${JSON.stringify(c.type)}`);
      if (!c.message) errors.push(`${where}/${c.id}: "message" is required`);
      if (c.type === 'custom-script' && !c.cmd) errors.push(`${where}/${c.id}: custom-script needs "cmd"`);
      if (c.type === 'http-probe' && !c.url) errors.push(`${where}/${c.id}: http-probe needs "url"`);
      if (c.type === 'text-match' && !c.pattern) errors.push(`${where}/${c.id}: text-match needs "pattern"`);
    }
    for (const s of f.scaffold ?? []) {
      if (!checkIds.has(s.id)) errors.push(`${where}: scaffold "${s.id}" does not answer any check`);
      // A scaffold entry with the wrong field name fails only at apply time (a crash, not a hint), so
      // it is refused here instead: `template` names the file under templates/, `to` the destination.
      if (!s.template) errors.push(`${where}: scaffold "${s.id}" needs "template"`);
      if (!s.to) errors.push(`${where}: scaffold "${s.id}" needs "to"`);
      if (s.template && !existsSync(join(TEMPLATES_DIR, s.template))) {
        errors.push(`${where}: scaffold "${s.id}" template ${s.template} does not exist`);
      }
    }
    for (const d of f.docs ?? []) {
      if (typeof d?.url === 'string' && d.url.includes('standard.codwen.com/facets')) {
        errors.push(`${where}: doc link uses the placeholder domain (${d.url}) - point at a real page or omit it`);
      }
    }
  }
  for (const [name, p] of Object.entries(catalog.profiles)) {
    for (const parent of p.extends ?? []) {
      if (!catalog.profiles[parent]) errors.push(`profile ${name}: extends unknown profile ${parent}`);
      if (parent === name) errors.push(`profile ${name}: cannot extend itself`);
    }
    for (const id of Object.keys(p.facets ?? {})) {
      if (!ids.has(id)) errors.push(`profile ${name}: unknown facet ${id}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Recursively resolve a profile (extends) into `{ facets: {id: level}, surfaces: Set }`. */
export function resolveProfile(catalog, name, seen = new Set()) {
  const profile = catalog.profiles[name];
  if (!profile) return { facets: {}, surfaces: [], missing: [name] };
  if (seen.has(name)) return { facets: {}, surfaces: [], cycles: [name] };
  seen.add(name);
  let facets = {};
  let surfaces = [];
  const missing = [];
  for (const parent of profile.extends ?? []) {
    const r = resolveProfile(catalog, parent, seen);
    facets = mergeLevels(facets, r.facets);
    surfaces = [...surfaces, ...r.surfaces];
    missing.push(...(r.missing ?? []));
  }
  facets = mergeLevels(facets, profile.facets ?? {});
  surfaces = [...surfaces, ...(profile.surfaces ?? [])];
  return { facets, surfaces: [...new Set(surfaces)], missing };
}

const ORDER = { core: 3, recommended: 2, advanced: 1 };
function mergeLevels(a, b) {
  const out = { ...a };
  for (const [id, level] of Object.entries(b)) {
    if (!out[id] || (ORDER[level] ?? 0) > (ORDER[out[id]] ?? 0)) out[id] = level;
  }
  return out;
}

export { mergeLevels };
