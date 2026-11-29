// Tests for src/glob.mjs.
//
// Each test is named for a property; the comment above it states the mutation that must make the
// test go red. If the test still passes after that mutation, it is not testing anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createGlobber, buildFileList, globToRegExp } from '../src/glob.mjs';

// NO LITTER: every temp root created here is removed once the file's tests are done.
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

test('globToRegExp: a single "*" stays inside one path segment', () => {
  // Mutation: emitting ".*" instead of "[^/]*" for "*" makes "a/b.ts" match -> this fails.
  const re = globToRegExp('*.ts');
  assert.equal(re.test('a.ts'), true);
  assert.equal(re.test('a/b.ts'), false);
});

test('globToRegExp: "**/" crosses zero or more directories', () => {
  // Mutation: dropping the "(?:[^/]+/)*" branch makes the nested paths stop matching.
  const re = globToRegExp('**/*.ts');
  assert.equal(re.test('a.ts'), true);
  assert.equal(re.test('src/a.ts'), true);
  assert.equal(re.test('src/nested/deep/a.ts'), true);
  assert.equal(re.test('a.js'), false);
});

test('globToRegExp: a bare "**" spans everything after the prefix', () => {
  // Mutation: emitting "[^/]*" for "**" would stop "src/**" matching a nested path.
  const re = globToRegExp('src/**');
  assert.equal(re.test('src/a/b.ts'), true);
  assert.equal(re.test('src/a.ts'), true);
  assert.equal(re.test('other/a.ts'), false);
});

test('globToRegExp: "?" matches exactly one non-slash character', () => {
  // Mutation: emitting ".*" for "?" would let "a.ts" and "a/b.ts" through.
  const re = globToRegExp('a?.ts');
  assert.equal(re.test('ab.ts'), true);
  assert.equal(re.test('a.ts'), false);
  assert.equal(re.test('a/b.ts'), false);
});

test('globToRegExp: "{a,b}" is an alternation of whole tokens', () => {
  // Mutation: treating "{" as a literal would stop the alternation matching either branch.
  const re = globToRegExp('*.{ts,js}');
  assert.equal(re.test('a.ts'), true);
  assert.equal(re.test('a.js'), true);
  assert.equal(re.test('a.py'), false);
  assert.equal(re.test('a.{ts,js}'), false);
});

test('literal fast path consults the filesystem, not the supplied file list', () => {
  // Mutation: if the literal branch searched the file list instead of existsSync, both assertions
  // flip ('present.txt' would be [] and 'ghost.txt' would be ['ghost.txt']).
  const root = mkroot('codwen-glob-lit-');
  write(root, 'present.txt', 'x');
  // The file list deliberately omits present.txt and names a file that does not exist.
  const glob = createGlobber(root, { files: ['ghost.txt'] });
  assert.deepEqual(glob('present.txt'), ['present.txt']);
  assert.deepEqual(glob('ghost.txt'), []);
});

test('index fast path returns exactly the brute-force set for common patterns', async () => {
  // Mutation: a broken extension/name index (or a wrong regex) makes one of these deepEqual calls
  // diverge from the brute-force filter over the same full file list.
  const root = mkroot('codwen-glob-idx-');
  write(root, 'a.ts');
  write(root, 'readme.md');
  write(root, 'package.json');
  write(root, 'src/b.ts');
  write(root, 'src/c.test.ts');
  write(root, 'src/nested/d.ts');
  write(root, 'src/nested/e.md');
  write(root, 'node_modules/junk.js'); // must be pruned from both sides
  write(root, '.git/config'); // must be pruned from both sides

  const all = await buildFileList(root);
  const glob = createGlobber(root); // no `files` -> it walks the tree itself

  for (const pat of ['**/*.ts', '**/*.md', '**/package.json', '**/*.test.ts']) {
    const brute = all.filter((f) => globToRegExp(pat).test(f)).sort();
    assert.deepEqual(glob(pat), brute, `pattern ${pat}`);
  }
});

test('buildFileList prunes ignored directories by name and returns none of their files', async () => {
  // Mutation: removing the IGNORE_DIRS name check (or the ignore-res filter) lets a pruned path leak
  // into the result and the loop below fires.
  const root = mkroot('codwen-glob-ignore-');
  write(root, 'src/keep.ts');
  write(root, 'node_modules/pkg/index.js');
  write(root, 'dist/bundle.js');
  write(root, '.git/config');
  write(root, 'target/debug.bin');

  const files = await buildFileList(root);
  assert.ok(files.includes('src/keep.ts'), 'the kept file must be present');
  for (const f of files) {
    assert.ok(!/(^|\/)(node_modules|dist|\.git|target)\//.test(f), `pruned path leaked: ${f}`);
  }
});
