// Behaviour tests for the ledger <-> GitHub Issues sync. Everything here is PURE except the two
// env-gate tests, which assert the clean no-op. No network, no `gh`, no real repo; ASCII only.
import test from 'node:test';
import assert from 'node:assert/strict';

import { keyFromBody, markerFor, planSync, syncLedger } from '../src/github-sync.mjs';

test('an item with no matching issue lands in create', () => {
  const items = [{ key: 'BC-1', title: 'Alpha', status: 'todo' }];
  const plan = planSync(items, [], { ledgerId: 'bc' });

  assert.equal(plan.create.length, 1);
  assert.equal(plan.create[0].key, 'BC-1');
  assert.equal(plan.update.length, 0);
  assert.equal(plan.close.length, 0);
});

test('an issue whose marker matches a changed item lands in update with the changed fields', () => {
  const marker = markerFor('bc', 'BC-2');
  const issues = [{ number: 12, title: '[bc] BC-2: Old title', body: `stale\n\n${marker}\n`, state: 'OPEN' }];
  const items = [{ key: 'BC-2', title: 'New title', status: 'in-progress', group: 'M1' }];

  const plan = planSync(items, issues, { ledgerId: 'bc' });

  assert.equal(plan.update.length, 1);
  const u = plan.update[0];
  assert.equal(u.issue.number, 12);
  assert.equal(u.item.key, 'BC-2');
  assert.deepEqual(Object.keys(u.changes).sort(), ['body', 'title']);
  assert.equal(u.changes.title, '[bc] BC-2: New title');
  assert.ok(u.changes.body.includes(markerFor('bc', 'BC-2')));
});

test('a done item maps its matching issue into close (and never into create)', () => {
  const issues = [{ number: 7, title: '[bc] BC-3', body: `${markerFor('bc', 'BC-3')}\n`, state: 'OPEN' }];
  const items = [{ key: 'BC-3', title: 'Done thing', status: 'done' }];

  const plan = planSync(items, issues, { ledgerId: 'bc' });

  assert.equal(plan.close.length, 1);
  assert.equal(plan.close[0].number, 7);
  assert.equal(plan.create.length, 0);
  assert.equal(plan.update.length, 0);
});

test('a dropped item with a closed issue is a no-op (idempotent)', () => {
  const issues = [{ number: 9, title: '[bc] BC-4', body: `${markerFor('bc', 'BC-4')}\n`, state: 'CLOSED' }];
  const items = [{ key: 'BC-4', title: 'Dropped', status: 'dropped' }];

  const plan = planSync(items, issues, { ledgerId: 'bc' });

  assert.equal(plan.create.length, 0);
  assert.equal(plan.update.length, 0);
  assert.equal(plan.close.length, 0);
});

test('a finished item with no issue is left alone (no create-just-to-close)', () => {
  const items = [{ key: 'BC-5', title: 'Already done', status: 'done' }];
  const plan = planSync(items, [], { ledgerId: 'bc' });

  assert.equal(plan.create.length, 0);
  assert.equal(plan.close.length, 0);
});

test('the marker round-trips through the body and ignores another ledger', () => {
  const body = `text\n\n${markerFor('bc', 'BC-6')}\n`;
  assert.equal(keyFromBody(body, 'bc'), 'BC-6');
  assert.equal(keyFromBody(body, 'other'), null);
  assert.equal(markerFor('bc', 'BC-6'), '<!-- codwen-ledger:bc:BC-6 -->');
});

test('syncLedger with no token is a clean skip and never touches the ledger', () => {
  const res = syncLedger('E:\\does\\not\\exist', { id: 'bc', path: 'docs/BC.ledger.jsonl' }, { repo: 'o/r', env: {} });

  assert.equal(res.skipped, true);
  assert.ok(res.reason);
  assert.equal(res.ok, undefined);
});

test('syncLedger treats an empty GH_TOKEN and no GITHUB_TOKEN as unauthenticated', () => {
  const res = syncLedger('.', { id: 'bc', path: 'docs/BC.ledger.jsonl' }, { repo: 'o/r', env: { GH_TOKEN: '', GITHUB_TOKEN: '' } });

  assert.equal(res.skipped, true);
});
