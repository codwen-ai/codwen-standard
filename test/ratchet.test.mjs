// Tests for src/ratchet.mjs.
//
// Every function is pure over a report object, so the reports are built by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBaseline, tightenBaseline, newFailures, resolvedFailures } from '../src/ratchet.mjs';

const check = (id, status) => ({ id, status });
const report = (facets) => ({ facets });

test('mergeBaseline is monotone: it never removes a known failure', () => {
  // Mutation: rebuilding the baseline from scratch (dropping the prior entry for "x") fails here.
  const rep = report([
    { id: 'a', checks: [check('x', 'pass'), check('y', 'fail')] },
    { id: 'b', checks: [check('z', 'fail')] },
  ]);
  const merged = mergeBaseline(rep, { a: ['x'], c: ['q'] });
  assert.deepEqual(merged.a, ['x', 'y']); // x kept even though it now passes
  assert.deepEqual(merged.b, ['z']); // newly failing check recorded
});

test('mergeBaseline keeps facets that are absent from this run', () => {
  // Mutation: not copying untouched facets erases debt on a partial run.
  const merged = mergeBaseline(report([{ id: 'a', checks: [check('x', 'fail')] }]), { a: ['x'], c: ['q'] });
  assert.deepEqual(merged.c, ['q']);
});

test('tightenBaseline drops resolved failures', () => {
  // Mutation: keeping "x" (now passing) means the ratchet can never shrink.
  const rep = report([{ id: 'a', checks: [check('x', 'pass'), check('y', 'fail')] }]);
  const tight = tightenBaseline(rep, { a: ['x', 'y'] });
  assert.deepEqual(tight.a, ['y']);
});

test('tightenBaseline drops facets that no longer appear in the report', () => {
  const rep = report([{ id: 'a', checks: [check('y', 'fail')] }]);
  const tight = tightenBaseline(rep, { a: ['y'], c: ['q'] });
  assert.equal(tight.c, undefined);
});

test('resolvedFailures reports exactly the baselined checks that no longer fail', () => {
  // Mutation: reporting baselined checks that still fail (x) breaks this set.
  const rep = report([{ id: 'a', checks: [check('x', 'fail'), check('y', 'pass')] }]);
  const resolved = resolvedFailures(rep, { a: ['x', 'y'], c: ['q'] });
  assert.deepEqual(resolved, [
    { facet: 'a', check: 'y' },
    { facet: 'c', check: 'q' },
  ]);
});

test('newFailures reports exactly the failures not yet baselined', () => {
  // Mutation: returning all failures (or none) breaks this list.
  const rep = report([
    { id: 'a', checks: [check('x', 'fail'), check('y', 'fail'), check('z', 'pass')] },
  ]);
  assert.deepEqual(newFailures(rep, { a: ['x'] }), [{ facet: 'a', check: 'y' }]);
  assert.deepEqual(newFailures(rep, {}), [
    { facet: 'a', check: 'x' },
    { facet: 'a', check: 'y' },
  ]);
});
