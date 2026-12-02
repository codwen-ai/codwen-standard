// Behaviour tests for the release driver's rules. The decisions are pure functions, so the rules that
// gate an irreversible `npm publish` are pinned here rather than remembered.
import test from 'node:test';
import assert from 'node:assert/strict';

import { changelogSection, exitCodeOf, preflightProblems, releaseSteps, scannableFiles, secretProblems, shellInvocation } from '../src/publish.mjs';

test('a killed command is a FAILURE, not a success', () => {
  // This is the bug that created a tag and a GitHub release for a version that was never published
  // (v1.5.0, 2026-11-29): `spawnSync` returns `status: null` when the child is killed by a signal, and
  // `status ?? 0` read that as exit 0. The publish driver then tagged a 404.
  assert.equal(exitCodeOf({ status: null, signal: 'SIGTERM' }), 1);
  assert.equal(exitCodeOf({ status: undefined }), 1);
  assert.equal(exitCodeOf({}), 1);
  assert.equal(exitCodeOf(null), 1);
  assert.equal(exitCodeOf({ status: 0 }), 0, 'a real zero stays zero');
  assert.equal(exitCodeOf({ status: 1 }), 1);
  assert.equal(exitCodeOf({ status: 128 }), 128);
});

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

test('an .env EXAMPLE is publishable: it is how a project documents its variables', () => {
  // Found by dogfooding: the 1.4.0 release was blocked by this package's own templates/.env.example.
  for (const p of ['templates/.env.example', '.env.sample', 'docs/.env.template']) {
    assert.deepEqual(secretProblems([{ path: p, text: 'API_URL=replace-me' }]), [], `${p} must be publishable`);
  }
  for (const p of ['.env', '.env.local', 'apps/web/.env.production']) {
    assert.match(secretProblems([{ path: p, text: 'x=1' }])[0], /credentials file/, `${p} must be refused`);
  }
});

test('a private key block is refused', () => {
  const problems = secretProblems([{ path: 'key.pem.txt', text: '-----BEGIN RSA PRIVATE KEY-----\nMIIE' }]);
  assert.match(problems[0], /private key block/);
});

test('only text a secret could hide in is scanned, under the size cap', () => {
  const files = ['src/a.mjs', 'assets/logo.png', '.env', 'big.md'];
  const sizes = { 'src/a.mjs': 100, 'assets/logo.png': 100, '.env': 10, 'big.md': 900 * 1024 };
  // `.env` is kept: the presence rule is checked in secretProblems, so dropping it here would hide it.
  assert.deepEqual(scannableFiles(files, (f) => sizes[f]), ['src/a.mjs', '.env']);
});

test('test files and fixtures are not content-scanned, but a credentials file still is', () => {
  // This package's own secret-scan test stopped its 1.4.0 release with two findings on fixtures. A
  // gate that blocks on its own fixtures gets disabled; the presence rule stays absolute.
  const files = ['test/publish.test.mjs', 'src/x.spec.js', 'fixtures/key.json', 'src/real.mjs', 'test/.env'];
  assert.deepEqual(scannableFiles(files, () => 10), ['src/real.mjs', 'test/.env']);
  const problems = secretProblems([{ path: 'test/.env', text: 'harmless=1' }]);
  assert.match(problems[0], /credentials file/);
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

test('on POSIX a command stays an argv array', () => {
  assert.deepEqual(shellInvocation('linux', 'npm', ['view', 'x']), { command: 'npm', args: ['view', 'x'], shell: false });
});

test('on Windows the command travels as one shell string, with the bare name', () => {
  // npm is a `.cmd` and gh is an `.exe`: neither can be spawned by bare name without a shell, and
  // asking for `gh.cmd` fails with "not recognized" -- measured while releasing 1.4.0, where the tag
  // was pushed but the GitHub release step died. Never guess an extension: cmd.exe resolves it.
  const inv = shellInvocation('win32', 'gh', ['release', 'view', 'v1.0.0']);
  assert.equal(inv.shell, true);
  assert.deepEqual(inv.args, []);
  assert.equal(inv.command, 'gh release view v1.0.0');
  assert.equal(/\.(cmd|exe)/i.test(inv.command), false);
});

test('an argument with a space is quoted when the command is joined', () => {
  assert.equal(
    shellInvocation('win32', 'npm', ['pack', '--pack-destination', 'C:\\a b\\c']).command,
    'npm pack --pack-destination "C:\\a b\\c"',
  );
});

test('a quoted argument is escaped the cmd.exe way (doubling the quote)', () => {
  assert.equal(shellInvocation('win32', 'node', ['-e', 'say "hi"']).command, 'node -e "say ""hi"""');
});

test('--via-ci stops at the tag: CI owns the publish, the registry check and the release', () => {
  // The mode exists because a local publish needs an npm identity this machine does not hold while CI
  // can use a trusted publisher. What must NOT survive in this mode is a second publisher: a local
  // `npm publish` racing the workflow, and a local `verify` reading a registry the workflow has not
  // written yet would fail a release that is going fine.
  const steps = releaseSteps({ viaCi: true });
  assert.ok(steps.includes('tag'), 'the tag is the trigger, so it must be created');
  assert.ok(steps.includes('ci-publish'), 'the workflow that finishes the release must be named');
  assert.equal(steps.includes('npm-publish'), false, 'two publishers would race');
  assert.equal(
    steps.some((s) => s.startsWith('npm-')),
    false,
    'no step may name a local npm action, whatever it is called: a RENAME of npm-publish survived this test until the prefix was asserted',
  );
  assert.equal(steps.includes('verify'), false, 'the registry check belongs to the workflow now');
  assert.equal(steps.indexOf('tag') > steps.indexOf('preflight'), true, 'a tag is only pushed after a clean pre-flight');
});

test('the default plan is the whole local release, in the order that keeps a false success impossible', () => {
  // v1.5.0 was tagged and released for a version the registry answered 404 for, so `verify` must sit
  // between the publish and the tag. A reordering here silently re-opens that defect.
  assert.deepEqual(releaseSteps(), ['preflight', 'npm-publish', 'verify', 'tag', 'release']);
  assert.deepEqual(releaseSteps({ viaCi: false }), releaseSteps(), 'an explicit false is the default path');
  assert.equal(releaseSteps().indexOf('verify') < releaseSteps().indexOf('tag'), true, 'verify before tag');
});
