// Tests for the claimable work queue (src/task.mjs) - claim semantics built on
// the ledger's append-only `claim` record. The properties that must NOT regress:
// a fresh claim blocks a second claimer, an expired claim frees the task,
// nextTask honours open deps, and a done task is never handed out again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRecord, appendRecord, fold, readLedger, ledgerFile, ulid } from '../src/ledger.mjs';
import { claimTask, nextTask, releaseTask, blockTask, doneTask, taskState } from '../src/task.mjs';

function tmpRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-task-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'test']);
    return dir;
}

function ledgerDef(path = 'docs/T.ledger.jsonl') {
    return { id: 't', kind: 'tracker', path };
}

function addTask(root, ledger, key, set = {}) {
    appendRecord(root, ledger, makeRecord({ op: 'add', key, set: { status: 'todo', ...set }, by: 'setup' }));
}

test('a fresh claim is refused for a second claimer', () => {
    const root = tmpRepo();
    const l = ledgerDef();
    addTask(root, l, 'T1');
    const first = claimTask(root, l, 'T1', { by: 'a', ttlMs: 60_000 });
    assert.equal(first.claimed, true, 'the first claimer wins');
    const second = claimTask(root, l, 'T1', { by: 'b', ttlMs: 60_000 });
    assert.equal(second.claimed, false, 'a fresh claim refuses the second claimer');
    assert.match(second.reason, /owned by 'a'/);
    assert.equal(fold(readLedger(ledgerFile(root, l)).records).byKey.get('T1').owner, 'a');
});

test('an expired claim frees the task for a new claimer', () => {
    const root = tmpRepo();
    const l = ledgerDef();
    addTask(root, l, 'T1');
    // Seed a claim whose record ts is 60s old, with a 1s TTL - i.e. expired.
    const oldWhen = Date.now() - 60_000;
    const stale = makeRecord({ op: 'claim', key: 'T1', by: 'a', set: { owner: 'a', status: 'in-progress' }, when: oldWhen });
    stale.extra = { claimId: ulid(oldWhen), ttlMs: 1_000 };
    appendRecord(root, l, stale);
    const res = claimTask(root, l, 'T1', { by: 'b', ttlMs: 1_000 });
    assert.equal(res.claimed, true, 'an expired claim lets a new agent claim the task');
    assert.equal(fold(readLedger(ledgerFile(root, l)).records).byKey.get('T1').owner, 'b');
});

test('nextTask skips an item with an open dependency', () => {
    const root = tmpRepo();
    const l = ledgerDef();
    addTask(root, l, 'T1', { deps: ['T9'] }); // T9 does not exist => open (fail-closed)
    addTask(root, l, 'T2');
    const got = nextTask(root, l, { by: 'a', ttlMs: 60_000 });
    assert.ok(got, 'a free task is returned');
    assert.equal(got.key, 'T2', 'the blocked-by-dep item T1 is skipped');
    assert.equal(got.owner, 'a');
    assert.equal(got.status, 'in-progress');
});

test('a done task is never handed out again', () => {
    const root = tmpRepo();
    const l = ledgerDef();
    addTask(root, l, 'T1');
    const claimed = nextTask(root, l, { by: 'a', ttlMs: 60_000 });
    assert.equal(claimed.key, 'T1');
    doneTask(root, l, 'T1', 'ran the test, saw it pass');
    assert.equal(nextTask(root, l, { by: 'a', ttlMs: 60_000 }), null, 'nothing is free after the only task is done');
    assert.equal(fold(readLedger(ledgerFile(root, l)).records).byKey.get('T1').status, 'done');
});

test('release, block and taskState reflect the fold', () => {
    const root = tmpRepo();
    const l = ledgerDef();
    addTask(root, l, 'T1');
    addTask(root, l, 'T2');
    claimTask(root, l, 'T1', { by: 'a', ttlMs: 60_000 });
    releaseTask(root, l, 'T1', { by: 'a' });
    blockTask(root, l, 'T2', 'waiting on infra', { by: 'a' });
    const st = taskState(root, l);
    assert.equal(st.todo, 1, 'T1 is free again after release');
    assert.equal(st.blocked, 1, 'T2 is blocked');
    assert.equal(st.claimed, 0);
    assert.equal(st.done, 0);
    assert.equal(st.staleClaims, 0);
});
