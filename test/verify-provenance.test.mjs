// Behaviour tests for the release-provenance predicate: what counts as a contradiction between the
// claim (name@version) and the artefacts that should carry it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { provenanceProblems } from '../templates/scripts/verify-provenance.mjs';

const GOOD = {
  name: '@codwen/standard',
  version: '1.4.0',
  tagExists: true,
  releaseExists: true,
  localShasum: 'a'.repeat(40),
  remoteShasum: 'a'.repeat(40),
};

test('a version that is tagged, released and published as the same tarball has no problems', () => {
  assert.deepEqual(provenanceProblems(GOOD), []);
});

test('an untagged version is a contradiction', () => {
  const problems = provenanceProblems({ ...GOOD, tagExists: false });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /v1\.4\.0 is not tagged/);
});

test('a tagged version with no release is a contradiction', () => {
  assert.match(provenanceProblems({ ...GOOD, releaseExists: false })[0], /has no GitHub release/);
});

test('gh being unavailable is NOT a contradiction, it is an unknown', () => {
  // The CLI filters this case out; the predicate must not invent a problem from a missing tool.
  assert.deepEqual(provenanceProblems({ ...GOOD, releaseExists: null }), []);
});

test('a registry tarball that differs from this commit is the whole point of the check', () => {
  const problems = provenanceProblems({ ...GOOD, remoteShasum: 'b'.repeat(40) });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /NOT this commit's tarball/);
});

test('a version that is not on the registry at all is a contradiction', () => {
  assert.match(provenanceProblems({ ...GOOD, remoteShasum: null })[0], /is not readable on the registry/);
});

test('nothing can be compared when the local pack failed', () => {
  assert.match(provenanceProblems({ ...GOOD, localShasum: null })[0], /could not pack the local tarball/);
});

test('every contradiction is reported at once, not just the first', () => {
  const problems = provenanceProblems({ ...GOOD, tagExists: false, releaseExists: false, remoteShasum: 'b'.repeat(40) });
  assert.equal(problems.length, 3);
});
