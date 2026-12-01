// The planner + executor: decide which facets apply to this project, run their checks, apply
// waivers / off / enforcement / baseline, and return a report object.
//
// The enforcement ladder is the heart of the "never block by default" promise:
//   warn  (default) — report only; never changes the exit code
//   new             — fail only failures that were NOT failing when the project adopted the standard
//   error           — always fail (opt-in, per check or per facet, never implied)
// `--strict` (CI-only) is the one switch that turns warn into fail for a single run.
import { loadCatalog } from './catalog.mjs';
import { createGlobber, buildFileList } from './glob.mjs';
import { createFileReader } from './fsread.mjs';
import { runCheck } from './checks.mjs';
import { codeOf, isSuppressible, collectSuppressions, findSuppression, SUPPRESSION_CODES } from './suppress.mjs';
import { API_VERSION } from './catalog.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const LEVELS = ['advanced', 'recommended', 'core'];

/**
 * A profile facet entry is either a bare level string (`"docs.truth": "core"`) or an object
 * (`"release.provenance": { "level": "recommended" }`). Everything downstream -- the "higher wins"
 * merge, `LEVELS.indexOf` for the level filter, and the report's `[level/severity]` tag -- needs the
 * level as a STRING.
 *
 * Found live 2026-11-29: the object form was passed through untouched, so the report printed
 * `[[object Object]/medium]`, `order[object]` was `undefined` (so the entry could never win a merge),
 * and `LEVELS.indexOf(object)` was -1 (so the level filter silently never excluded it).
 * @param {string|{level?: string}|undefined} entry
 * @returns {string|undefined}
 */
export function entryLevel(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && typeof entry.level === 'string') return entry.level;
  return undefined;
}

function applicable(facet, kind, surfaces) {
  const at = facet.appliesTo ?? {};
  const kinds = at.kinds ?? ['*'];
  if (at.excludeKinds?.includes(kind)) return false;
  if (!kinds.includes('*') && kind && !kinds.includes(kind)) return false;
  const want = at.surfaces ?? ['*'];
  if (want.includes('*') || surfaces.includes('*')) return true;
  return want.some((s) => surfaces.includes(s));
}

/**
 * A facet can also be gated on the SHAPE of the repository rather than on its kind: `libs.internal`
 * asks about shared workspace packages, which a single-package library cannot have, and the store
 * facets ask about distribution channels a repository that declares none does not have. Without this,
 * those facets reported as MISSING on every repository that is not a monorepo (measured 2026-11-30:
 * 300 missing facets across 18 repositories, a large share of them this class).
 *
 * Returns the reason string when the gate closes, or null when the facet applies. `whenFiles` is an
 * "any of these" list: one marker is enough.
 * @param {object} facet
 * @param {(rel: string) => boolean} hasFile
 * @returns {string|null}
 */
export function shapeGateReason(facet, hasFile) {
  const want = facet.appliesTo?.whenFiles;
  if (!Array.isArray(want) || want.length === 0) return null;
  if (want.some((rel) => hasFile(rel))) return null;
  return `not applicable: none of ${want.join(', ')} is present (this repository has no such shape)`;
}

function globAny(globs, patterns) {
  if (!globs?.length) return false;
  return globs.some((p) => patterns.some((g) => p === g || p.startsWith(g.replace(/\*\*.*$/, ''))));
}

/**
 * @param {object} args
 * @param {string} args.root
 * @param {object} args.project  from loadProject()
 * @param {object} [args.catalog]
 * @param {string} [args.catalogDir]
 * @param {boolean} [args.deep]
 * @param {string} [args.level]         'core'|'recommended'|'advanced'|'all'
 * @param {string[]} [args.facets]      restrict to these facet ids
 * @param {string[]} [args.changedFiles] for --changed
 * @param {boolean} [args.strict]
 * @param {(cmd: string, o: object) => Promise<{code:number, tail?:string}>} [args.runCommand]
 * @param {(url: string) => string} [args.expandUrl]
 */
export async function runStandard(args) {
  const started = Date.now();
  const catalog = args.catalog ?? loadCatalog(args.catalogDir);
  const project = args.project;
  const standard = project.standard ?? {};
  const deep = Boolean(args.deep);
  const strict = Boolean(args.strict);
  const levelFilter = args.level && args.level !== 'all' ? args.level : null;
  const walkStart = Date.now();
  const fileList = args.fileList ?? (await buildFileList(project.root));
  const walkMs = Date.now() - walkStart;
  const glob = createGlobber(project.root, { files: fileList });

  // Which facets does the profile set name, and at what level?
  const profileLevels = {};
  let profileSurfaces = [];
  for (const name of project.profiles) {
    const p = catalog.profiles[name];
    if (!p) continue;
    Object.assign(profileLevels, mergePreferHigher(profileLevels, p.facets ?? {}));
    profileSurfaces.push(...(p.surfaces ?? []));
  }
  const surfaces = project.surfaces.length && !(project.surfaces.length === 1 && project.surfaces[0] === '')
    ? project.surfaces
    : [...new Set(profileSurfaces)] || ['*'];

  const ctx = {
    root: project.root,
    glob,
    reader: args.reader ?? createFileReader(project.root),
    attestations: standard.attestations ?? {},
    deep,
    runCommand: args.runCommand,
    expandUrl: args.expandUrl,
  };

  // Explicit suppression is resolved ONCE for the whole run: the marker set comes from
  // `codwen.standard.json` and from inline comments, and every facet inherits it (no per-facet code).
  const suppressions = collectSuppressions({
    standard,
    catalog,
    fileList,
    reader: ctx.reader,
    deep,
  });

  const wanted = new Set(Object.keys(profileLevels));
  const facetResults = [];
  let notApplicable = 0;
  let skippedByChange = 0;

  for (const facet of catalog.facets) {
    if (args.facets?.length && !args.facets.includes(facet.id)) continue;
    if (!wanted.has(facet.id)) continue;

    const override = standard.facets?.[facet.id] ?? {};
    const enforce = override.enforce ?? 'warn';
    // `profileLevels` holds normalised level STRINGS (mergePreferHigher does the one conversion), so
    // there is no second `entryLevel` call here -- having it in both places made either mutation a
    // no-op, because each copy silently compensated for the other (found by mutation testing).
    const level = override.level ?? profileLevels[facet.id] ?? facet.level ?? 'recommended';
    const disabled = (standard.off ?? []).includes(facet.id) || enforce === 'off';

    if (levelFilter && LEVELS.indexOf(level) > LEVELS.indexOf(levelFilter)) continue;
    // Two ways a facet can be out of scope: the project's kind/surface, or the SHAPE of the repository
    // (a shared-workspace facet on a single-package repo). Both are reported as `skip` with the reason,
    // never as a pass: an absent facet and a satisfied facet are different facts.
    const skipReason =
      (applicable(facet, project.kind, surfaces)
        ? null
        : 'not applicable to this project kind/surface') ??
      shapeGateReason(facet, (rel) => existsSync(join(project.root, rel)));
    if (skipReason) {
      notApplicable++;
      if (args.all) {
        facetResults.push({
          id: facet.id,
          title: facet.title,
          category: facet.__category,
          level,
          severity: facet.severity ?? 'medium',
          status: 'skip',
          enforce,
          agent: facet.agent ?? null,
          scaffold: [],
          ms: 0,
          note: skipReason,
          checks: [],
        });
      }
      continue;
    }
    if (args.changedFiles?.length && facet.paths?.length) {
      if (!globAny(facet.paths, args.changedFiles)) {
        skippedByChange++;
        continue;
      }
    }

    const offChecks = new Set(override.off ?? []);
    const waivers = override.waivers ?? [];
    const today = new Date().toISOString().slice(0, 10);
    const baselined = new Set(standard.baseline?.[facet.id] ?? []);
    const checkResults = [];
    const facetStart = Date.now();

    for (const check of facet.checks ?? []) {
      const checkStart = Date.now();
      const cLevel = check.level ?? level;
      if (levelFilter && LEVELS.indexOf(cLevel) > LEVELS.indexOf(levelFilter)) continue;

      if (disabled) {
        checkResults.push({ id: check.id, code: codeOf(facet, check), status: 'disabled', enforce, fix: check.fix, docs: check.docs ?? null, ms: 0 });
        continue;
      }
      if (offChecks.has(check.id)) {
        checkResults.push({ id: check.id, code: codeOf(facet, check), status: 'disabled', enforce, fix: check.fix, docs: check.docs ?? null, ms: 0 });
        continue;
      }

      const w = waivers.find((x) => x.check === check.id);
      if (w && (!w.until || w.until >= today)) {
        checkResults.push({ id: check.id, code: codeOf(facet, check), status: 'waived', enforce, message: `waived: ${w.reason}`, fix: check.fix, ms: 0 });
        continue;
      }

      let res;
      try {
        res = await runCheck({ ...check, __facetId: facet.id }, ctx);
      } catch (err) {
        res = { status: 'fail', message: `check threw: ${String(err?.message ?? err).slice(0, 160)}` };
      }

      const code = codeOf(facet, check);
      // An explicit, reasoned suppression turns a finding into a REPORTED `suppressed` result - it is
      // never hidden and never blocks. A code the facet declares non-suppressible is left as a finding
      // (the suppression itself is reported separately by the `standard.suppression` facet).
      let status = res.status;
      let suppressedBy = null;
      let suppressionReason = null;
      if ((status === 'fail' || status === 'info') && isSuppressible(facet, check)) {
        const s = findSuppression(code, res.evidence, suppressions);
        if (s) {
          status = 'suppressed';
          suppressedBy = s.source;
          suppressionReason = s.reason;
        }
      }

      const isFail = status === 'fail';
      const isBaselined = isFail && baselined.has(check.id);
      let blocking = false;
      if (isFail) {
        if (enforce === 'error') blocking = true;
        else if (enforce === 'new') blocking = !isBaselined;
        else if (strict) blocking = true;
      }
      checkResults.push({
        id: check.id,
        code,
        status,
        enforce,
        message: w && w.until && w.until < today ? `${res.message ?? 'failing'} (waiver expired ${w.until})` : res.message ?? check.message,
        fix: check.fix,
        docs: check.docs ?? null,
        evidence: res.evidence ?? [],
        baselined: isBaselined,
        blocking,
        suppressedBy,
        suppressionReason,
        waiverExpired: Boolean(w && w.until && w.until < today),
        ms: Date.now() - checkStart,
      });
    }

    const anyFail = checkResults.some((c) => c.status === 'fail');
    const anyInfo = checkResults.some((c) => c.status === 'info');
    const anySuppressed = checkResults.some((c) => c.status === 'suppressed');
    const anyPass = checkResults.some((c) => c.status === 'pass');
    const status = disabled
      ? 'disabled'
      : anyFail
        ? 'fail'
        : anyInfo || anySuppressed
          ? 'info'
          : anyPass
            ? 'pass'
            : 'skip';

    facetResults.push({
      id: facet.id,
      title: facet.title,
      category: facet.__category,
      level,
      severity: facet.severity ?? 'medium',
      status,
      enforce,
      agent: facet.agent ?? null,
      scaffold: (facet.scaffold ?? []).map((s) => s.id),
      ms: Date.now() - facetStart,
      checks: checkResults,
    });
  }

  // A malformed or dishonest suppression is itself a finding, reported under one engine-owned facet so
  // it flows through the same summary, exit code and renderers as everything else.
  if (suppressions.invalid.length) {
    const enforce = standard.facets?.['standard.suppression']?.enforce ?? 'warn';
    const checks = suppressions.invalid.map((e, i) => {
      const at = e.source === 'inline' ? `${e.file}:${e.line}` : 'codwen.standard.json';
      const slug = String(e.target || e.file || i).replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '');
      return {
        id: `suppression-${i + 1}-${slug || 'entry'}`,
        code: e.code ?? SUPPRESSION_CODES.malformed,
        status: 'fail',
        enforce,
        message: e.problem,
        fix: 'give the suppression a reason (`-- <why>`), point it at a code the catalog defines, or remove it; a non-suppressible code is resolved in code or config, never suppressed',
        evidence: [at],
        blocking: enforce === 'error' || strict,
        baselined: false,
        waiverExpired: false,
        ms: 0,
      };
    });
    facetResults.push({
      id: 'standard.suppression',
      title: 'Suppression hygiene',
      category: 'standard',
      level: 'core',
      severity: 'high',
      status: 'fail',
      enforce,
      agent: null,
      scaffold: [],
      ms: 0,
      checks,
    });
  }

  const all = facetResults.flatMap((f) => f.checks);
  const summary = {
    pass: all.filter((c) => c.status === 'pass').length,
    fail: all.filter((c) => c.status === 'fail').length,
    info: all.filter((c) => c.status === 'info').length,
    skip: all.filter((c) => c.status === 'skip').length,
    disabled: all.filter((c) => c.status === 'disabled').length,
    waived: all.filter((c) => c.status === 'waived').length,
    suppressed: all.filter((c) => c.status === 'suppressed').length,
    invalidSuppressions: suppressions.invalid.length,
    expiredWaivers: all.filter((c) => c.waiverExpired).length,
    blocking: all.filter((c) => c.blocking).length,
    facets: facetResults.length,
    notApplicable,
    skippedByChange,
  };

  return {
    apiVersion: API_VERSION,
    catalogVersion: catalog.manifest.catalogVersion,
    standardRange: standard.standard ?? null,
    catalogDrift: Boolean(standard.standard) && !satisfies(catalog.manifest.catalogVersion, standard.standard),
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    walkMs,
    files: fileList.length,
    deep,
    strict,
    repo: {
      root: project.root,
      slug: project.slug,
      name: project.name,
      kind: project.kind,
      surfaces,
      profiles: project.profiles,
      gitRemote: project.gitRemote ?? null,
      standardPath: project.standardPath ?? null,
      errors: project.errors ?? [],
    },
    summary,
    suppressions: {
      applied: all
        .filter((c) => c.status === 'suppressed')
        .map((c) => ({ code: c.code, check: c.id, source: c.suppressedBy, reason: c.suppressionReason })),
      invalid: suppressions.invalid.map((e) => ({
        code: e.code,
        target: e.target ?? e.code,
        source: e.source,
        at: e.source === 'inline' ? `${e.file}:${e.line}` : 'codwen.standard.json',
        problem: e.problem,
      })),
    },
    facets: facetResults.sort((a, b) => a.level.localeCompare(b.level) || a.id.localeCompare(b.id)),
  };
}

/** Minimal semver-range check for `^x.y.z` / `~x.y.z` / `>=x.y.z` / `x.y.z`. */
export function satisfies(version, range) {
  if (!range) return true;
  const v = version.split('.').map(Number);
  const clean = String(range).trim();
  const m = /\^|~|>=|=/.exec(clean);
  const r = clean.replace(/^[\^~>=]+/, '').split('.').map(Number);
  if (!m) return version === clean;
  const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  if (cmp(v, r) < 0) return false;
  if (m[0] === '^') return v[0] === r[0];
  if (m[0] === '~') return v[0] === r[0] && v[1] === r[1];
  return true;
}

function mergePreferHigher(a, b) {
  const out = { ...a };
  const order = { core: 3, recommended: 2, advanced: 1 };
  for (const [k, entry] of Object.entries(b)) {
    // Normalise FIRST -- this is the ONE place the entry shape is converted, so `profileLevels` always
    // holds level strings. An object entry compared with `order[object]` was `undefined` -> `?? 0`, so
    // it could never win a merge, and the merged value stayed an object.
    const lvl = entryLevel(entry);
    if (lvl === undefined) continue;
    if (!out[k] || (order[lvl] ?? 0) > (order[out[k]] ?? 0)) out[k] = lvl;
  }
  return out;
}
