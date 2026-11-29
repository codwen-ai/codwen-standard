// Behaviour tests for the tarball gate. The predicate is pure, so the pack itself is exercised by
// running the script (CI does that); here we pin what makes a pack acceptable.
import test from 'node:test';
import assert from 'node:assert/strict';

import { packedBinProblems } from '../scripts/verify-pack.mjs';

const FILES = ['package/package.json', 'package/bin/codwen.mjs'];

test('a good pack has no problems', () => {
  const manifest = { name: '@codwen/standard', version: '1.3.2', bin: { codwen: 'bin/codwen.mjs' } };
  assert.deepEqual(packedBinProblems(manifest, FILES), []);
});

test('a missing bin entry is refused, because the package would install no command', () => {
  const problems = packedBinProblems({ name: 'x', version: '1' }, FILES);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no "bin" entry/);
});

test('the "./" prefix npm 12 strips is refused', () => {
  // This is the exact defect: npm accepts the manifest, warns, removes the entry and publishes.
  const problems = packedBinProblems({ bin: { codwen: './bin/codwen.mjs' } }, FILES);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /keeps a "\.\/" prefix/);
});

test('a bin target that is not in the tarball is refused', () => {
  const problems = packedBinProblems({ bin: { codwen: 'bin/codwen.mjs' } }, ['package/package.json']);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /is not in the tarball/);
});

test('the expected command must be offered, whatever else is', () => {
  const problems = packedBinProblems({ bin: { other: 'bin/codwen.mjs' } }, FILES);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /does not offer the "codwen" command/);
});

test('an empty bin object counts as missing, not as present', () => {
  assert.match(packedBinProblems({ bin: {} }, FILES)[0], /no "bin" entry/);
});
