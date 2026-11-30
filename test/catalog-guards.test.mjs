// Guards for the catalog and the check engine itself: the defects here make a check fail forever or
// pass for the wrong reason, and none of them are visible in a report that only says "fail".
//
// Every test in this file exists because one of them was found LIVE on 2026-11-29:
//   - `(?m)` is a PCRE/Python inline-flag group; JavaScript throws "Invalid group", so the check could
//     never pass and `codwen issues` filed an issue no fix could close;
//   - `[])]` is an empty character class followed by a stray `)`, so the pattern never compiled either;
//   - two `^`-anchored patterns had no `m` flag, so they only ever looked at the FIRST line of a file;
//   - `text-match` ignored `file`, so a check that read "CHANGELOG.md" scanned the entire tree;
//   - a profile entry written as `{ "level": … }` reached the report as an object (`[[object Object]]`)
//     and could never win the "higher level wins" merge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadCatalog, validateCatalog } from '../src/catalog.mjs';
import { runCheck } from '../src/checks.mjs';
import { buildFileList, createGlobber } from '../src/glob.mjs';
import { entryLevel, runStandard } from '../src/run.mjs';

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

/** A root whose CHANGELOG.md has NO version heading but which carries a decoy in another file. */
async function scopingFixture() {
  const root = mkroot('codwen-scope-');
  write(root, 'package.json', '{}\n');
  write(root, 'CHANGELOG.md', '# Changelog\n\nnothing versioned here\n');
  write(root, 'docs/decoy.md', '# Decoy\n\n## 9.9.9 - in the wrong file\n');
  const files = await buildFileList(root);
  return { root, glob: createGlobber(root, { files }) };
}

const HEADING = '^## \\d+\\.\\d+\\.\\d+';

/** The SHIPPED definition, not a copy: a guard that tests a private copy guards nothing. */
function shippedCheck(facetId, checkId) {
  const catalog = loadCatalog();
  const facet = catalog.facets.find((f) => f.id === facetId);
  assert.ok(facet, `${facetId} must be in the shipped catalog`);
  const check = (facet.checks ?? []).find((c) => c.id === checkId);
  assert.ok(check, `${facetId}#${checkId} must be in the shipped catalog`);
  return check;
}

test('migration-journal matches the drizzle layout this machine actually uses', async () => {
  // Found LIVE 2026-11-29 by testing the detector instead of believing it: 8 of 17 repositories keep
  // the journal at `<x>/drizzle/meta/_journal.json` (codai `packages/db/drizzle/meta/`, brivio
  // `drizzle/meta/`, mmo `apps/web/drizzle/meta/`, …) and the check reported "no migration journal"
  // (critical) for every one of them. The list had `**/migrations/meta/_journal.json` and
  // `**/journal.json`; the second requires the basename to be exactly `journal.json`, so a file named
  // `_journal.json` never matched. The sibling `migration-dir` check already claims `**/drizzle/**`,
  // which is what proved the intent.
  const check = shippedCheck('data.migrations', 'migration-journal');
  const run = async (root) =>
    runCheck(check, { root, glob: createGlobber(root, { files: await buildFileList(root) }) });

  const drizzle = mkroot('codwen-journal-drizzle-');
  write(drizzle, 'package.json', '{}\n');
  write(drizzle, 'packages/db/drizzle/meta/_journal.json', '{ "entries": [] }\n');
  assert.equal((await run(drizzle)).status, 'pass', 'packages/db/drizzle/meta/_journal.json must satisfy the check');

  const short = mkroot('codwen-journal-short-');
  write(short, 'package.json', '{}\n');
  write(short, 'drizzle/meta/_journal.json', '{ "entries": [] }\n');
  assert.equal((await run(short)).status, 'pass', 'a root-level drizzle/meta/_journal.json must satisfy it too');

  const migrations = mkroot('codwen-journal-migrations-');
  write(migrations, 'package.json', '{}\n');
  write(migrations, 'db/migrations/meta/_journal.json', '{ "entries": [] }\n');
  assert.equal((await run(migrations)).status, 'pass', 'the shape the old list already covered must keep passing');

  // NON-VACUITY: without this, the three assertions above would also hold if the check passed on
  // everything. A repository with no journal anywhere must still FAIL.
  const bare = mkroot('codwen-journal-bare-');
  write(bare, 'package.json', '{}\n');
  write(bare, 'packages/db/schema.ts', 'export const x = 1;\n');
  assert.equal((await run(bare)).status, 'fail', 'a repository with no journal at all must still fail');
});

test('cost-declared matches a cost document whose name carries the word mid-name', async () => {
  // Same class as the drizzle journal, found by auditing all 117 `file-exists` checks against the 17
  // repositories: `cost.model#cost-declared` matched NONE of them, while the only cost record in the
  // fleet is `docs/business/research/R11-inference-costs-margin.md` — the list required the basename to
  // START with `cost`, and the word is in the middle.
  const check = shippedCheck('cost.model', 'cost-declared');
  const run = async (root) =>
    runCheck(check, { root, glob: createGlobber(root, { files: await buildFileList(root) }) });

  const withDoc = mkroot('codwen-cost-');
  write(withDoc, 'package.json', '{}\n');
  write(withDoc, 'docs/business/research/R11-inference-costs-margin.md', '# inference costs and margin\n');
  assert.equal((await run(withDoc)).status, 'pass', 'a nested *cost* document must satisfy the check');

  const bare = mkroot('codwen-cost-bare-');
  write(bare, 'package.json', '{}\n');
  write(bare, 'docs/README.md', '# docs\n');
  assert.equal((await run(bare)).status, 'fail', 'a repository with no cost document must still fail');
});

test('subprocessors accepts the record where an application actually keeps it', async () => {
  // Found by the same audit: `privacy.data#subprocessors` matched 0/17 while codai keeps the record in
  // application code — `apps/web/lib/legal/subprocessors.ts`, imported by `dpa.ts` and published at
  // codai.ro/subprocessors — and the list only looked under `docs/`, or for a `.md`. (Checked before
  // changing it: `release.provenance#provenance-script` is NOT this class — this repository ships that
  // script and its fix names `codwen scaffold release.provenance`.)
  const check = shippedCheck('privacy.data', 'subprocessors');
  const run = async (root) =>
    runCheck(check, { root, glob: createGlobber(root, { files: await buildFileList(root) }) });

  const inCode = mkroot('codwen-subprocessors-');
  write(inCode, 'package.json', '{}\n');
  write(inCode, 'apps/web/lib/legal/subprocessors.ts', 'export const PROCESSORS = [];\n');
  assert.equal((await run(inCode)).status, 'pass', 'a legal module named subprocessors must satisfy the check');

  const bare = mkroot('codwen-subprocessors-bare-');
  write(bare, 'package.json', '{}\n');
  write(bare, 'apps/web/lib/legal/privacy.ts', 'export const x = 1;\n');
  assert.equal((await run(bare)).status, 'fail', 'without a subprocessors record the check must still fail');
});

test('every text-match pattern in the shipped catalog compiles', () => {
  // A pattern that throws makes its check FAIL forever, and the issue loop then files a finding that
  // cannot be resolved. The validator refuses one at commit time; this test is the second lock, and it
  // covers patterns reached through a profile rather than through a facet file.
  const catalog = loadCatalog();
  const bad = [];
  let total = 0;
  for (const facet of catalog.facets) {
    for (const c of facet.checks ?? []) {
      if (c.type !== 'text-match' || typeof c.pattern !== 'string') continue;
      total += 1;
      try {
        new RegExp(c.pattern, c.flags ?? '');
      } catch (err) {
        bad.push(`${facet.id}/${c.id}: ${err.message}`);
      }
    }
  }
  assert.ok(total > 100, `the catalog should carry many text-match patterns, saw ${total}`);
  assert.deepEqual(bad, [], `these patterns can never match anything: ${bad.join(' | ')}`);
});

test('the multiline flag is honoured, so a heading on line two is found', async () => {
  const root = mkroot('codwen-flags-');
  write(root, 'package.json', '{}\n');
  write(root, 'CHANGELOG.md', '# Changelog\n\n## 1.2.3 - 2026-01-01\n');
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });

  const withM = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, flags: 'm', file: 'CHANGELOG.md', message: 'm' }, { root, glob });
  const withoutM = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, file: 'CHANGELOG.md', message: 'm' }, { root, glob });

  assert.equal(withM.status, 'pass', 'with `m`, the heading on line 3 must match');
  assert.equal(withoutM.status, 'fail', 'without `m`, `^` anchors to the start of the whole file');
});

test('text-match "file" scopes the search to that path', async () => {
  // Mutation: ignoring `file` (using only `globs`) makes the first assertion fail, because the decoy in
  // docs/decoy.md satisfies the pattern from anywhere in the tree.
  const { root, glob } = await scopingFixture();
  const scoped = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, flags: 'm', file: 'CHANGELOG.md', message: 'm' }, { root, glob });
  const unscoped = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, flags: 'm', message: 'm' }, { root, glob });

  assert.equal(scoped.status, 'fail', 'CHANGELOG.md has no heading, so the scoped check must fail');
  assert.equal(unscoped.status, 'pass', 'the decoy in another file proves the unscoped form is not scoped');
});

test('text-match "file" and "globs" both address the same file', async () => {
  const root = mkroot('codwen-globs-');
  write(root, 'package.json', '{}\n');
  write(root, 'CHANGELOG.md', '## 2.0.0 - 2026-01-01\n');
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });
  const viaFile = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, flags: 'm', file: 'CHANGELOG.md', message: 'm' }, { root, glob });
  const viaGlobs = await runCheck({ id: 'c', type: 'text-match', pattern: HEADING, flags: 'm', globs: ['CHANGELOG.md'], message: 'm' }, { root, glob });
  assert.equal(viaFile.status, 'pass');
  assert.equal(viaGlobs.status, 'pass');
});

// --- the validator refuses the defects the engine can no longer hide ---------------------------

function catalogWith(check, profileEntry = 'core') {
  const facet = {
    id: 'fx.one',
    title: 'Fx',
    summary: 's',
    severity: 'medium',
    level: 'core',
    appliesTo: { kinds: ['*'] },
    checks: [check],
  };
  return {
    manifest: { catalogVersion: '1.0.0' },
    facets: [facet],
    profiles: { core: { id: 'core', extends: [], surfaces: ['*'], facets: { 'fx.one': profileEntry } } },
    byId: new Map([[facet.id, facet]]),
  };
}

test('validateCatalog refuses a pattern that does not compile', () => {
  const res = validateCatalog(catalogWith({ id: 'c', type: 'text-match', pattern: '(?m)^## \\d+', message: 'm' }));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('does not compile')), res.errors.join('; '));
});

test('validateCatalog refuses a flags string that is not a JavaScript flag string', () => {
  const res = validateCatalog(catalogWith({ id: 'c', type: 'text-match', pattern: 'a', flags: 'M', message: 'm' }));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('"flags" must be a JavaScript flag string')), res.errors.join('; '));
});

test('validateCatalog accepts a valid pattern with valid flags', () => {
  const res = validateCatalog(catalogWith({ id: 'c', type: 'text-match', pattern: '^## \\d+\\.\\d+', flags: 'm', message: 'm' }));
  assert.deepEqual(res.errors, []);
});

test('validateCatalog refuses a profile entry whose level is not a level', () => {
  const ok = validateCatalog(catalogWith({ id: 'c', type: 'file-exists', path: 'x', message: 'm' }, { level: 'recommended' }));
  assert.deepEqual(ok.errors, [], 'the object form with a valid level is fine');
  for (const entry of [{ level: 'nope' }, {}, 'nope', null]) {
    const res = validateCatalog(catalogWith({ id: 'c', type: 'file-exists', path: 'x', message: 'm' }, entry));
    assert.equal(res.ok, false, `entry ${JSON.stringify(entry)} must be refused`);
    assert.ok(res.errors.some((e) => e.includes('has no valid level')), res.errors.join('; '));
  }
});

// --- the profile entry normalisation -----------------------------------------------------------

test('entryLevel reads both shapes and refuses junk', () => {
  assert.equal(entryLevel('core'), 'core');
  assert.equal(entryLevel({ level: 'recommended' }), 'recommended');
  assert.equal(entryLevel({}), undefined);
  assert.equal(entryLevel(null), undefined);
  assert.equal(entryLevel(42), undefined);
});

test('an object profile entry reaches the report as a level STRING', async () => {
  // Before the fix the report printed `[[object Object]/medium]`, `order[object]` was undefined so the
  // entry could never win a merge, and `LEVELS.indexOf(object)` was -1 so the level filter never
  // excluded it. All three came from the same missing normalisation.
  const root = mkroot('codwen-level-');
  write(root, 'package.json', '{}\n');
  const catalog = catalogWith({ id: 'c', type: 'file-exists', path: 'definitely-missing.txt', message: 'm' }, { level: 'core' });
  const report = await runStandard({
    root,
    project: { root, slug: 'fx', name: 'fx', kind: 'repo', profiles: ['core'], surfaces: ['*'], standard: {}, errors: [] },
    catalog,
    fileList: [],
  });
  assert.equal(report.facets[0].level, 'core');
});

test('the scaffolded script and this repository own copy do not drift', () => {
  // The facet ships `templates/scripts/verify-provenance.mjs` and this repository runs its own copy at
  // `scripts/verify-provenance.mjs`, because the facet applies to a published library and this package
  // is one. Two copies exist on purpose; drifting apart would mean the check that runs here is not the
  // check a consumer receives.
  const template = readFileSync(new URL('../templates/scripts/verify-provenance.mjs', import.meta.url), 'utf8');
  const installed = readFileSync(new URL('../scripts/verify-provenance.mjs', import.meta.url), 'utf8');
  assert.equal(installed, template, 'scripts/verify-provenance.mjs must be a byte-identical copy of the template');
});

test('every shipped schema parses as JSON', () => {
  // A schema that does not parse is unusable for every consumer (editors, validators, agents) and the
  // catalog validator does not read these files, so nothing noticed that standard.schema.json shipped
  // unparseable for two versions: an inserted `perf` block left the object unterminated (2026-11-29).
  const dir = new URL('../catalog/schema/', import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(names.length >= 3, `expected several schemas, saw ${names.length}`);
  for (const name of names) {
    const text = readFileSync(new URL(name, dir), 'utf8');
    assert.doesNotThrow(() => JSON.parse(text), `${name} must parse`);
  }
});

test('the standard schema allows the fields the tool actually writes', () => {
  // `perf` is written by `codwen perf --update`; an editor told "additionalProperties: false" with no
  // `perf` key would flag every written document as invalid.
  const schema = JSON.parse(readFileSync(new URL('../catalog/schema/standard.schema.json', import.meta.url), 'utf8'));
  for (const key of ['standard', 'profiles', 'surfaces', 'off', 'facets', 'perf', 'attestations', 'reporters']) {
    assert.ok(key in schema.properties, `the schema must describe "${key}"`);
  }
});

test('the brand-book checks select the paths the fleet actually uses, and the words it writes', async () => {
  // Found LIVE 2026-11-30 by `codwen dead-probes`: all three matched nothing in 16 repositories, and
  // both causes hid a real artefact. `brand/**/*.md` needs a TOP-LEVEL `brand/` directory, so brivio's
  // `docs/brand/README.md` was never selected; and the heading branch only matched a heading that
  // STARTS with the keyword, so "Clear space & minimum sizes" (codai, mmo, caelia, dragoscatalin,
  // vmui) and a root `TRADEMARKS.md` (mmo) were invisible while `\btrademark\b` missed caelia's
  // "Trade-mark".
  const root = mkroot('codwen-brand-');
  write(root, 'docs/brand/README.md', '# Brand\n\nPrefer screenshots over stock photos.\n');
  write(root, 'TRADEMARKS.md', '# Trademark Policy\n\nYou may not use the mark.\n');
  write(root, 'brand/BRAND.md', '# Brand\n\n## Clear space & minimum sizes\n\nThe mark needs 24px.\n');
  const files = await buildFileList(root);
  const glob = createGlobber(root, { files });

  for (const id of ['brand-book-imagery', 'brand-book-usage-policy', 'brand-book-placement']) {
    const check = shippedCheck('brand.identity', id);
    const res = await runCheck(check, { root, glob });
    assert.equal(res.status, 'pass', `${id} must fire on the fixture: ${JSON.stringify(res)}`);
    assert.ok((res.evidence ?? []).length > 0, `${id} must name the file it matched`);
  }

  // Non-vacuity: the OLD glob set must NOT reach brivio's file, or the fix was never load-bearing.
  const oldGlobs = ['**/BRAND.md', 'brand/**/*.md', 'docs/**/brand*.md'];
  const reachedByOldGlobs = oldGlobs.some((g) => glob(g).includes('docs/brand/README.md'));
  assert.equal(
    reachedByOldGlobs,
    false,
    'the pre-fix globs must not select docs/brand/README.md, or this test proves nothing',
  );
  assert.ok(
    (shippedCheck('brand.identity', 'brand-book-imagery').globs ?? []).includes('**/brand/**/*.md'),
    'the shipped globs must carry the fix',
  );
});
