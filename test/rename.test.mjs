// Tests for `codwen rename` — the census/classify/apply/gate spine, on a throwaway repository built
// in a temp dir. The mutation case proves the classifier is load-bearing: if a record were rewritten,
// apply would have touched docs/decisions (it must not).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { validateManifest } from '../src/rename/manifest.mjs';
import { census, byFile } from '../src/rename/census.mjs';
import { classifyOccurrence, blindReplaceRisks } from '../src/rename/classify.mjs';
import { applyRename } from '../src/rename/apply.mjs';
import { newOffenders, writeBaseline, readBaseline } from '../src/rename/gate.mjs';
import { runRenameCommand } from '../src/rename/index.mjs';

const MANIFEST = {
  id: 'demo',
  brand: { from: 'codai', to: 'Codwen' },
  rewrites: [{ from: 'codai', to: 'Codwen' }],
  keepPatterns: ['x-codai-', 'CODAI_'],
  skipPaths: ['docs/decisions/'],
  recordGlobs: ['CHANGELOG*'],
  generated: [{ glob: 'packages/sdk/src/generated/**', command: 'node -e "process.exit(0)"' }],
  shims: [{ kind: 'env', from: 'CODAI_KEY', to: 'CODWEN_KEY', note: 'read both for one release' }],
};

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'rename-'));
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text, 'utf8');
  };
  put('src/app.ts', "export const appName = 'codai app';\nexport const header = 'x-codai-id';\nexport const key = process.env.CODAI_KEY;\n");
  put('README.md', '# Welcome to codai\n');
  put('docs/decisions/0001-adr.md', 'The brand codai is retired.\n');
  put('CHANGELOG.md', 'codai 1.0.0\n');
  put('packages/sdk/src/generated/gateway.ts', "export const name = 'codai gateway';\n");
  mkdirSync(join(root, '.rename'), { recursive: true });
  writeFileSync(join(root, '.rename', 'demo.json'), `${JSON.stringify(MANIFEST, null, 2)}\n`, 'utf8');
  return root;
}

test('census classifies display / ident / record / generated', () => {
  const root = makeRepo();
  try {
    const m = validateManifest(MANIFEST);
    const c = census(root, m);
    assert.equal(c.byClass.display, 2, 'src/app.ts string + README prose');
    assert.equal(c.byClass.ident, 2, 'x-codai-id header + CODAI_KEY env');
    assert.equal(c.byClass.record, 2, 'the ADR (skipPath) + CHANGELOG (recordGlob)');
    assert.equal(c.byClass.generated, 1, 'the generated file');
    // The generated file is generated, the ADR is a record — neither may be a display hit.
    assert.ok(!c.occurrences.some((o) => o.class === 'display' && o.path.startsWith('docs/decisions/')));
    assert.ok(byFile(c).has('README.md'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('apply rewrites ONLY display, is idempotent, and leaves records/idents intact', () => {
  const root = makeRepo();
  try {
    const m = validateManifest(MANIFEST);
    const before = readFileSync(join(root, 'docs/decisions/0001-adr.md'), 'utf8');
    const r = applyRename(root, census(root, m), m, { write: true });
    assert.equal(r.write, true);
    assert.match(readFileSync(join(root, 'src/app.ts'), 'utf8'), /'Codwen app'/);
    assert.match(readFileSync(join(root, 'src/app.ts'), 'utf8'), /'x-codai-id'/);
    assert.match(readFileSync(join(root, 'src/app.ts'), 'utf8'), /CODAI_KEY/);
    assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /Welcome to Codwen/);
    assert.equal(readFileSync(join(root, 'docs/decisions/0001-adr.md'), 'utf8'), before, 'record untouched');
    assert.equal(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), 'codai 1.0.0\n', 'recordGlob untouched');
    // Idempotent: a second census has no display hits left.
    assert.equal(census(root, m).byClass.display, 0);
    assert.equal(applyRename(root, census(root, m), m, { write: true }).linesChanged, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lint flags files a blind replace would corrupt (mixed display + protected)', () => {
  const root = makeRepo();
  try {
    const m = validateManifest(MANIFEST);
    const risks = blindReplaceRisks(census(root, m).occurrences);
    assert.deepEqual(risks.map((r) => r.path), ['src/app.ts']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate: baseline must exist or hold the offenders; a NEW display occurrence fails', () => {
  const root = makeRepo();
  try {
    const m = validateManifest(MANIFEST);
    const base = join(root, '.rename', 'demo.baseline.json');
    // No baseline yet -> every display offender is NEW.
    assert.equal(newOffenders(census(root, m), readBaseline(base).offenders).length, 2);
    writeBaseline(base, census(root, m).occurrences.filter((o) => o.class === 'display').map((o) => `${o.path}::${o.text}`));
    assert.equal(newOffenders(census(root, m), readBaseline(base).offenders).length, 0);
    // A new prose page introduces a NEW offender the baseline does not know.
    writeFileSync(join(root, 'NEW.md'), 'a fresh codai mention\n', 'utf8');
    assert.equal(newOffenders(census(root, m), readBaseline(base).offenders).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: census/apply/gate/lint exit codes match', () => {
  const root = makeRepo();
  try {
    assert.equal(runRenameCommand(['census', '--root', root], { root }), 0);
    assert.equal(runRenameCommand(['lint', '--root', root], { root }), 1, 'mixed file is a lint failure');
    assert.equal(runRenameCommand(['gate', '--root', root], { root }), 1, 'offenders vs empty baseline');
    assert.equal(runRenameCommand(['gate', '--write-baseline', '--root', root], { root }), 0);
    assert.equal(runRenameCommand(['gate', '--root', root], { root }), 0, 'baseline now holds them');
    assert.equal(runRenameCommand(['apply', '--write', '--root', root], { root }), 0);
    assert.equal(runRenameCommand(['gate', '--root', root], { root }), 0, 'clean after the rewrite');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MUTATION: the classifier is load-bearing (a record is never display)', () => {
  // If the classifier collapsed record->display, this line would classify as display and apply would
  // rewrite it. Pin the predicate directly.
  assert.equal(classifyOccurrence({ line: 'codai here', start: 0, end: 5, pathClass: 'record' }), 'record');
  assert.equal(classifyOccurrence({ line: 'codai here', start: 0, end: 5, pathClass: 'generated' }), 'generated');
  assert.equal(classifyOccurrence({ line: "const a = 'codai';", start: 11, end: 16, pathClass: 'normal' }), 'display');
  assert.equal(classifyOccurrence({ line: 'x-codai-id', start: 2, end: 7, pathClass: 'normal' }), 'ident');
  assert.equal(classifyOccurrence({ line: 'CODAI', start: 0, end: 5, pathClass: 'normal' }), 'ident');
  // Namespaced/path ids stay identifiers (the family a word-boundary rule false-flags).
  assert.equal(classifyOccurrence({ line: 'build:codai', start: 6, end: 11, pathClass: 'normal' }), 'ident');
  assert.equal(classifyOccurrence({ line: 'const m = "[codai:urgent]";', start: 12, end: 17, pathClass: 'normal' }), 'ident');
  assert.equal(classifyOccurrence({ line: 'urn:codai:acr', start: 4, end: 9, pathClass: 'normal' }), 'ident');
  // An interpolation placeholder is an id (a runtime key substituted elsewhere), never copy.
  assert.equal(classifyOccurrence({ line: 'operated by {codai}. bye', start: 13, end: 18, pathClass: 'normal' }), 'ident');
  assert.equal(classifyOccurrence({ line: '`${codai}`', start: 3, end: 8, pathClass: 'normal' }), 'ident');
  // A path segment stays an id.
  assert.equal(classifyOccurrence({ line: "'/opt/codai/'", start: 6, end: 11, pathClass: 'normal' }), 'ident');
  // A code comment line is never display copy.
  assert.equal(classifyOccurrence({ line: ' * uses the `codai` alias', start: 13, end: 18, pathClass: 'normal' }), 'ident');
  // Prose: a bare word is copy, an inline-code span is an id, a fenced block is code.
  assert.equal(classifyOccurrence({ line: 'Open **codai** now', start: 7, end: 12, pathClass: 'normal', bareWordIsCopy: true }), 'display');
  assert.equal(classifyOccurrence({ line: 'the `codai` alias', start: 5, end: 10, pathClass: 'normal', bareWordIsCopy: true }), 'ident');
  assert.equal(classifyOccurrence({ line: "description: 'model `codai`, web'", start: 21, end: 26, pathClass: 'normal' }), 'ident');
  assert.equal(classifyOccurrence({ line: 'const x = new Codai()', start: 14, end: 19, pathClass: 'normal', bareWordIsCopy: true, inCode: true }), 'ident');
});
