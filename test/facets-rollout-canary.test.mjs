// Tests for the staged-rollout (canary) extension of the `ops.rollout` facet.
//
// The contract:
//   - `ops.rollout` ships a `rollout-plan-declared` and a `rollout-plan-valid` check with stable codes;
//   - `rollout-plan-valid` VALIDATES the plan: stages monotonic to 100%, a dwell time per stage,
//     promote+revert criteria present, a revert path named;
//   - it is VENDOR-NEUTRAL: nothing in the new checks names a cloud provider;
//   - the shipped template (`templates/codwen.rollout.json`) satisfies the declared rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { loadCatalog, validateCatalog } from '../src/catalog.mjs';
import { runCheck, evalRule } from '../src/checks.mjs';
import { createGlobber, buildFileList } from '../src/glob.mjs';

const roots = [];
function mkroot(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
function write(root, rel, text = '') {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
test.after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

const catalog = loadCatalog();
const rollout = catalog.byId.get('ops.rollout');
const checkById = new Map(rollout.checks.map((c) => [c.id, c]));

async function runRoot(root, checkId) {
  const files = await buildFileList(root);
  return runCheck(checkById.get(checkId), { root, glob: createGlobber(root, { files }) });
}

const VALID_PLAN = {
  stages: [
    { percent: 5, dwellMinutes: 15 },
    { percent: 25, dwellMinutes: 30 },
    { percent: 100, dwellMinutes: 0 },
  ],
  criteria: {
    promote: { errorRateBelow: 0.01, dwellMinutes: 15 },
    revert: { errorRateAbove: 0.05, sloBreach: true },
  },
  revert: { command: 'return traffic to the previous revision', toRevision: 'previous' },
};

function planRepo(plan) {
  const root = mkroot('codwen-canary-');
  write(root, 'package.json', '{}\n');
  write(root, 'codwen.rollout.json', `${JSON.stringify(plan, null, 2)}\n`);
  return root;
}

// --- the shipped facet carries the canary checks ---------------------------------------------

test('ops.rollout carries the canary checks with stable codes', () => {
  const byId = new Map(rollout.checks.map((c) => [c.id, c]));
  assert.ok(byId.has('rollout-plan-declared'), 'rollout-plan-declared must exist');
  assert.ok(byId.has('rollout-plan-valid'), 'rollout-plan-valid must exist');
  assert.equal(byId.get('rollout-plan-declared').code, 'CX-ROL-007');
  assert.equal(byId.get('rollout-plan-valid').code, 'CX-ROL-008');
  assert.equal(byId.get('rollout-plan-valid').type, 'json-rules');
  assert.equal(validateCatalog(catalog).ok, true, 'the catalog must validate');
});

test('the new canary checks are vendor-neutral', () => {
  // A rollout plan must not require a specific cloud vendor. The declaration, its rules and its
  // message may only speak in generic terms.
  const banned = /gcloud|aws |azure|vercel|cloudflare|ecs|eks|lambda|cloud run|kubernetes|k8s/i;
  for (const id of ['rollout-plan-declared', 'rollout-plan-valid']) {
    const text = JSON.stringify(checkById.get(id));
    assert.doesNotMatch(text, banned, `${id} must not name a cloud vendor`);
  }
});

// --- behaviour: a valid plan passes, each broken shape fails ---------------------------------

test('rollout-plan-valid passes a well-formed plan', async () => {
  const res = await runRoot(planRepo(VALID_PLAN), 'rollout-plan-valid');
  assert.equal(res.status, 'pass', JSON.stringify(res));
});

test('rollout-plan-valid fails a plan whose stages are not monotonic', async () => {
  const plan = { ...VALID_PLAN, stages: [{ percent: 50, dwellMinutes: 10 }, { percent: 25, dwellMinutes: 10 }, { percent: 100, dwellMinutes: 0 }] };
  const res = await runRoot(planRepo(plan), 'rollout-plan-valid');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /ascending/i);
});

test('rollout-plan-valid fails a plan that does not reach 100%', async () => {
  const plan = { ...VALID_PLAN, stages: [{ percent: 5, dwellMinutes: 10 }, { percent: 50, dwellMinutes: 10 }] };
  const res = await runRoot(planRepo(plan), 'rollout-plan-valid');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /last/i);
});

test('rollout-plan-valid fails a stage with no dwell time', async () => {
  const plan = { ...VALID_PLAN, stages: [{ percent: 5 }, { percent: 100, dwellMinutes: 0 }] };
  const res = await runRoot(planRepo(plan), 'rollout-plan-valid');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /must have/i);
});

test('rollout-plan-valid fails a plan with no revert criteria', async () => {
  const plan = { stages: VALID_PLAN.stages, criteria: { promote: { errorRateBelow: 0.01 } }, revert: { command: 'x' } };
  const res = await runRoot(planRepo(plan), 'rollout-plan-valid');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /criteria/i);
});

test('rollout-plan-valid fails a plan that names no revert path', async () => {
  const plan = { stages: VALID_PLAN.stages, criteria: VALID_PLAN.criteria, revert: { note: 'see the runbook' } };
  const res = await runRoot(planRepo(plan), 'rollout-plan-valid');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /revert|rollback/i);
});

test('rollout-plan-valid reports info (not a pass) when no plan is declared', async () => {
  const root = mkroot('codwen-canary-none-');
  write(root, 'package.json', '{}\n');
  const res = await runRoot(root, 'rollout-plan-valid');
  assert.equal(res.status, 'info', 'a missing declaration must not be claimed as a pass');
});

test('rollout-plan-declared passes with a plan and fails without one', async () => {
  assert.equal((await runRoot(planRepo(VALID_PLAN), 'rollout-plan-declared')).status, 'pass');
  const bare = mkroot('codwen-canary-bare-');
  write(bare, 'package.json', '{}\n');
  assert.equal((await runRoot(bare, 'rollout-plan-declared')).status, 'fail');
});

// --- the rule engine, directly ---------------------------------------------------------------

test('evalRule: monotonic, eachHas, anyPresent, required and lastEquals behave', () => {
  const doc = { a: [1, 2, 3], b: [{ x: 1 }, { y: 2 }], c: { d: 'yes' } };
  assert.equal(evalRule(doc, { kind: 'monotonic', pointer: '/a', direction: 'asc' }).ok, true);
  assert.equal(evalRule({ a: [3, 2, 1] }, { kind: 'monotonic', pointer: '/a', direction: 'asc' }).ok, false);
  assert.equal(evalRule(doc, { kind: 'eachHas', pointer: '/b', keys: ['x', 'y'] }).ok, true);
  assert.equal(evalRule(doc, { kind: 'eachHas', pointer: '/b', keys: ['x', 'y'], requireAll: true }).ok, false);
  assert.equal(evalRule(doc, { kind: 'anyPresent', pointers: ['/c/z', '/c/d'] }).ok, true);
  assert.equal(evalRule(doc, { kind: 'required', pointer: '/c/d' }).ok, true);
  assert.equal(evalRule(doc, { kind: 'required', pointer: '/nope' }).ok, false);
  assert.equal(evalRule({ a: [1, 2, 100] }, { kind: 'lastEquals', pointer: '/a', value: 100 }).ok, true);
});

// --- the shipped template satisfies the declared rules ----------------------------------------

test('the shipped template (templates/codwen.rollout.json) satisfies every declared rule', () => {
  const tmpl = JSON.parse(readFileSync(new URL('../templates/codwen.rollout.json', import.meta.url), 'utf8'));
  for (const rule of checkById.get('rollout-plan-valid').rules) {
    const v = evalRule(tmpl, rule);
    assert.equal(v.ok, true, `template fails rule ${rule.kind}${rule.pointer ? ` ${rule.pointer}` : ''}: ${v.why}`);
  }
});

test('the scaffold names the template that exists', () => {
  const entry = (rollout.scaffold ?? []).find((s) => s.id === 'rollout-plan-declared');
  assert.ok(entry, 'a scaffold entry for rollout-plan-declared must exist');
  assert.equal(entry.template, 'codwen.rollout.json');
  assert.equal(entry.to, 'codwen.rollout.json');
});
