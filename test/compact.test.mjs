// Tests for src/compact.mjs - the ledger compaction that folds an append-only
// log into ONE reversible snapshot without changing the engine.
//
// The properties that must NOT regress:
//   - a compacted file is smaller AND folds to the same state (round-trip equal);
//   - re-running compaction on an already-compacted file stays bounded;
//   - keepLastN keeps the last N raw records after the snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRecord, readLedger, fold, LEDGER_EXT } from '../src/ledger.mjs';
import { compactLedger, expandSnapshots, planCompact } from '../src/compact.mjs';

function tmpRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-compact-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'test']);
    return dir;
}

function ledgerDef(root, path = 'docs/T.ledger.jsonl') {
    return {
        id: 't',
        kind: 'tracker',
        path,
        views: [
            { format: 'csv', path: path.replace(LEDGER_EXT, '.csv') },
            { format: 'md', path: path.replace(LEDGER_EXT, '.md') },
        ],
    };
}

function writeRecords(root, ledger, records) {
    const file = join(root, ledger.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
    return file;
}

function lines(file) {
    return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '');
}

function raw(file) {
    return lines(file).map((l) => JSON.parse(l));
}

// 50 records over 10 keys, mixing add/set/note and one close, so the fold has
// fields, notes, owners and a status change to reproduce.
function fiftyRecords() {
    const recs = [];
    for (let i = 0; i < 50; i++) {
        const key = `K${i % 10}`;
        const when = 1000 + i;
        if (i % 4 === 0) {
            recs.push(makeRecord({ op: 'add', key, set: { title: `T${i}`, group: `G${i % 3}`, status: 'todo' }, by: 'w', when }));
        } else if (i % 4 === 1) {
            recs.push(makeRecord({ op: 'set', key, set: { priority: (i % 3) + 1 }, by: 'w', when }));
        } else if (i % 4 === 2) {
            recs.push(makeRecord({ op: 'note', key, note: `n${i}`, by: 'w', when }));
        } else if (i === 47) {
            recs.push(makeRecord({ op: 'close', key, set: { evidence: 'ran it' }, by: 'w', when }));
        } else {
            recs.push(makeRecord({ op: 'set', key, set: { owner: `a${i}` }, by: 'w', when }));
        }
    }
    return recs;
}

test('50 records compact to one line and the fold round-trips exactly', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const recs = fiftyRecords();
    const file = writeRecords(root, l, recs);

    const originalFold = fold(readLedger(file).records).items;
    assert.equal(originalFold.length, 10, 'ten distinct keys');

    const res = compactLedger(root, l, { keepLastN: 0 });
    assert.equal(res.recordsBefore, 50);
    assert.equal(res.recordsAfter, 1, 'one snapshot line for the whole log');
    assert.equal(res.equalFolds, true, 'the compacted file folds to the original state');
    assert.ok(res.after < res.before, 'the file shrank');
    assert.equal(lines(file).length, 1, 'far fewer lines than 50');

    const reread = fold(expandSnapshots(raw(file))).items;
    assert.deepEqual(reread, originalFold, 'expandSnapshots(read).fold() deep-equals the original fold');
    // the tail after the snapshot is what is not yet folded: with keepLastN 0 there is none
    assert.equal(raw(file)[0].op, 'snapshot');
});

test('re-running compaction on an already-compacted file stays bounded', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const file = writeRecords(root, l, fiftyRecords());

    const r1 = compactLedger(root, l, { keepLastN: 0 });
    const r2 = compactLedger(root, l, { keepLastN: 0 });

    assert.ok(r2.recordsAfter <= r1.recordsAfter, 'no growth on a second run');
    assert.ok(r2.after <= r1.after + 64, 'byte size stays bounded');
    assert.equal(r2.equalFolds, true, 'the fold is still equal after re-running');
    assert.equal(lines(file).length, 1, 'still a single snapshot line');
    assert.equal(r2.recordsAfter, 1);
});

test('keepLastN keeps the last N raw records after the snapshot', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const recs = [
        makeRecord({ op: 'add', key: 'K0', set: { title: 'first' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'add', key: 'K1', set: { title: 'second' }, by: 'w', when: 1001 }),
        makeRecord({ op: 'note', key: 'K0', note: 'a note', by: 'w', when: 1002 }),
        makeRecord({ op: 'set', key: 'K1', set: { priority: 2 }, by: 'w', when: 1003 }),
        makeRecord({ op: 'add', key: 'K2', set: { title: 'third' }, by: 'w', when: 1004 }),
        makeRecord({ op: 'set', key: 'K0', set: { owner: 'ann' }, by: 'w', when: 1005 }),
        makeRecord({ op: 'set', key: 'K1', set: { owner: 'bob' }, by: 'w', when: 1006 }),
        makeRecord({ op: 'note', key: 'K2', note: 'later', by: 'w', when: 1007 }),
        makeRecord({ op: 'add', key: 'K3', set: { title: 'fourth' }, by: 'w', when: 1008 }),
        makeRecord({ op: 'close', key: 'K0', set: { evidence: 'done' }, by: 'w', when: 1009 }),
    ];
    const file = writeRecords(root, l, recs);
    const originalFold = fold(readLedger(file).records).items;

    const res = compactLedger(root, l, { keepLastN: 3 });
    const after = raw(file);
    assert.equal(after.length, 4, 'one snapshot + three kept raw records');
    assert.equal(after[0].op, 'snapshot');
    assert.deepEqual(
        after.slice(1).map((r) => r.id),
        recs.slice(-3).map((r) => r.id),
        'the last three raw records are kept verbatim, in order',
    );
    assert.equal(res.recordsAfter, 4);
    assert.equal(res.equalFolds, true, 'snapshot + tail folds back to the original state');
    assert.deepEqual(fold(expandSnapshots(after)).items, originalFold);
});

test('planCompact reports what would be written without touching disk', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const file = writeRecords(root, l, fiftyRecords().slice(0, 6));
    const beforeText = readFileSync(file, 'utf8');

    const plan = planCompact(root, l, { keepLastN: 2 });
    assert.equal(plan.records[0].op, 'snapshot');
    assert.equal(plan.records.length, 3, 'snapshot + two kept records');
    assert.ok(Array.isArray(plan.folded) && plan.folded.length > 0);
    assert.ok(plan.snapshotBytes > 0);
    assert.equal(readFileSync(file, 'utf8'), beforeText, 'planCompact did not write');
});
