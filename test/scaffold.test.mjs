// Tests for the scaffold step: create what is missing, never overwrite what exists, top up an
// append-template idempotently, and write nothing under dryRun.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyScaffold } from '../src/scaffold.mjs';

const TEMPLATES = fileURLToPath(new URL('../templates/', import.meta.url));

const catalog = {
  byId: new Map([
    [
      'demo.hygiene',
      {
        id: 'demo.hygiene',
        scaffold: [
          { id: 'editorconfig', template: '.editorconfig', to: '.editorconfig' },
          { id: 'docs', template: 'docs/README.md', to: 'docs/README.md' },
          { id: 'gitignore-covers-env', template: 'gitignore-append.txt', to: '.gitignore', when: 'always' },
          { id: 'readme', template: 'AGENTS.md', to: 'never.txt' },
        ],
      },
    ],
  ]),
};

const report = {
  facets: [
    {
      id: 'demo.hygiene',
      scaffold: ['editorconfig', 'docs', 'gitignore-covers-env', 'readme'],
      checks: [
        { id: 'editorconfig', status: 'fail' },
        { id: 'docs', status: 'fail' },
        { id: 'gitignore-covers-env', status: 'fail' },
        { id: 'readme', status: 'pass' }, // must never be scaffolded for
      ],
    },
  ],
};

const project = { slug: 'demo', profiles: ['core'] };

const SENTINEL = 'SENTINEL - must not be overwritten\n';
const PRE_EXISTING = '# pre-existing line\n';

let root;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'codwen-scaffold-'));
  writeFileSync(join(root, '.editorconfig'), SENTINEL, 'utf8');
  writeFileSync(join(root, '.gitignore'), PRE_EXISTING, 'utf8');
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function lineCount(text, line) {
  return text.split(/\r?\n/).filter((l) => l === line).length;
}

test('dryRun reports what it would write but writes nothing', () => {
  const res = applyScaffold({ root, catalog, project, report, dryRun: true });

  assert.ok(res.created.includes('docs/README.md'), 'would create docs/README.md');
  assert.ok(res.created.includes('.gitignore'), 'would append to .gitignore');
  assert.ok(res.skipped.some((s) => s.startsWith('.editorconfig')), 'existing file lands in skipped');
  assert.ok(!res.created.includes('never.txt'), 'a passing check is never scaffolded for');

  assert.equal(existsSync(join(root, 'docs', 'README.md')), false, 'dry-run created nothing');
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), PRE_EXISTING, '.gitignore untouched');
  assert.equal(readFileSync(join(root, '.editorconfig'), 'utf8'), SENTINEL, '.editorconfig untouched');
});

test('a missing file is created and an existing file is never overwritten', () => {
  const res = applyScaffold({ root, catalog, project, report, dryRun: false });

  // (a) created, with parent directories, repo-relative and forward-slashed
  assert.ok(res.created.includes('docs/README.md'));
  assert.equal(existsSync(join(root, 'docs', 'README.md')), true);
  assert.match(readFileSync(join(root, 'docs', 'README.md'), 'utf8'), /Documentation/);

  // (b) never overwritten, and reported
  assert.ok(!res.created.includes('.editorconfig'), 'existing .editorconfig not reported created');
  assert.ok(res.skipped.some((s) => s.startsWith('.editorconfig')));
  assert.equal(readFileSync(join(root, '.editorconfig'), 'utf8'), SENTINEL);

  // a passing check is still never scaffolded for
  assert.equal(existsSync(join(root, 'never.txt')), false);
});

test('the append template adds only lines that are not already present', () => {
  const tmpl = readFileSync(join(TEMPLATES, 'gitignore-append.txt'), 'utf8');
  const sample = tmpl.split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#'));

  const body = readFileSync(join(root, '.gitignore'), 'utf8');
  assert.ok(body.startsWith(PRE_EXISTING), 'existing content kept at the top');
  assert.ok(body.includes('.env'), 'missing env lines were appended');
  assert.equal(lineCount(body, sample), 1, `appended exactly one "${sample}" line`);
});

test('a second run is idempotent for the append template', () => {
  const before = readFileSync(join(root, '.gitignore'), 'utf8');
  const res = applyScaffold({ root, catalog, project, report, dryRun: false });
  const after = readFileSync(join(root, '.gitignore'), 'utf8');

  assert.equal(after, before, 'file unchanged on the second run');
  assert.ok(!res.created.includes('.gitignore'), 'nothing to append the second time');
  assert.ok(res.skipped.some((s) => s.startsWith('.gitignore')));
  assert.ok(!res.created.includes('docs/README.md'), 'existing file is not re-created');
});
