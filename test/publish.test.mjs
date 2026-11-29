// Behaviour tests for the release driver's rules. The decisions are pure functions, so the rules that
// gate an irreversible `npm publish` are pinned here rather than remembered.
import test from 'node:test';
import assert from 'node:assert/strict';

import { changelogSection, preflightProblems, scannableFiles, secretProblems } from '../src/publish.mjs';

test('a clean set of files has no secrets', () => {
  assert.deepEqual(secretProblems([{ path: 'src/a.mjs', text: 'export const a = 1;' }, { path: 'README.md', text: 'docs' }]), []);
});

test('a key-shaped string is reported with the file it is in', () => {
  const problems = secretProblems([{ path: 'src/config.mjs', text: 'const k = "sk-abcdefghij0123456789AB";' }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^src\/config\.mjs: looks like an OpenAI-style key/);
});

test('a credentials FILE is refused even when its content looks harmless', () => {
  const problems = secretProblems([{ path: '.env.production', text: 'PUBLIC=yes' }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /credentials file/);
});

test('a private key block is refused', () => {
  const problems = secretProblems([{ path: 'key.pem.txt', text: '-----BEGIN RSA PRIVATE KEY-----\nMIIE' }]);
  assert.match(problems[0], /private key block/);
});

test('only text a secret could hide in is scanned, under the size cap', () => {
  const files = ['src/a.mjs', 'assets/logo.png', '.env', 'big.md'];
  const sizes = { 'src/a.mjs': 100, 'assets/logo.png': 100, '.env': 10, 'big.md': 900 * 1024 };
  assert.deepEqual(scannableFiles(files, (f) => sizes[f]), ['src/a.mjs']);
});

test('a pushed HEAD at an unpublished version with every gate green is releasable', () => {
  assert.deepEqual(
    preflightProblems({
      dirty: false,
      head: 'a'.repeat(40),
      upstream: 'a'.repeat(40),
      publishedVersion: null,
      version: '1.4.0',
      testExit: 0,
      validateExit: 0,
      packProblems: [],
      secretProblems: [],
    }),
    [],
  );
});

test('the working tree being dirty does NOT block a release, because the export is what ships', () => {
  const problems = preflightProblems({
    dirty: true,
    head: 'a'.repeat(40),
    upstream: 'a'.repeat(40),
    publishedVersion: null,
    version: '1.4.0',
    testExit: 0,
    validateExit: 0,
  });
  assert.deepEqual(problems, []);
});

test('an unpushed HEAD blocks the release: a tag must name a commit others can fetch', () => {
  const problems = preflightProblems({
    dirty: false,
    head: 'a'.repeat(40),
    upstream: 'b'.repeat(40),
    publishedVersion: null,
    version: '1.4.0',
    testExit: 0,
    validateExit: 0,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /is not pushed/);
});

test('a version that is already published blocks the release', () => {
  const problems = preflightProblems({
    dirty: false,
    head: 'a'.repeat(40),
    upstream: 'a'.repeat(40),
    publishedVersion: '1.4.0',
    version: '1.4.0',
    testExit: 0,
    validateExit: 0,
  });
  assert.match(problems[0], /already published/);
});

test('a failing test, an invalid catalog, a stripped bin and a secret all block it, each named', () => {
  const problems = preflightProblems({
    dirty: false,
    head: 'a'.repeat(40),
    upstream: 'a'.repeat(40),
    publishedVersion: null,
    version: '1.4.0',
    testExit: 1,
    validateExit: 2,
    packProblems: ['bin would be stripped'],
    secretProblems: ['src/x.mjs: looks like a GitHub token'],
  });
  assert.equal(problems.length, 4);
  assert.ok(problems.some((p) => p.includes('test suite failed')));
  assert.ok(problems.some((p) => p.includes('did not validate')));
  assert.ok(problems.some((p) => p.startsWith('pack: ')));
  assert.ok(problems.some((p) => p.startsWith('secret: ')));
});

test('the changelog section for a version is the text up to the next heading', () => {
  const text = '# Changelog\n\n## 1.4.0 - 2026-11-29\n\n### Added\n\n- a thing\n\n## 1.3.1 - 2026-11-29\n\nold\n';
  assert.equal(changelogSection(text, '1.4.0'), '## 1.4.0 - 2026-11-29\n\n### Added\n\n- a thing');
  assert.equal(changelogSection(text, '9.9.9'), null);
});

test('the last section of a changelog still resolves', () => {
  const text = '## 1.0.0 - 2026-01-01\n\nonly section\n';
  assert.equal(changelogSection(text, '1.0.0'), '## 1.0.0 - 2026-01-01\n\nonly section');
});
