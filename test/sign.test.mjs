// Tests for detached ed25519 signatures over ledger records.
// Properties that must NOT regress: a signed record verifies, a tampered one does
// not, and "unsigned" is never reported as "valid".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRecord, LEDGER_EXT } from '../src/ledger.mjs';
import {
    generateKeypair,
    signRecord,
    verifyRecord,
    isSigned,
    signLedger,
    verifyLedger,
} from '../src/sign.mjs';

function tmpRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-sign-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    return dir;
}

function ledgerDef(path = 'docs/T.ledger.jsonl') {
    return { id: 't', kind: 'tracker', path, views: [] };
}

function writeLedger(root, ledger, records) {
    mkdirSync(join(root, ledger.path, '..'), { recursive: true });
    writeFileSync(join(root, ledger.path), records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

test('generate -> sign -> verify true', () => {
    const { publicKey, privateKey } = generateKeypair();
    const rec = makeRecord({ op: 'add', key: 'A', set: { title: 'hello' }, note: 'first', by: 'alice', when: 1000 });
    const signed = signRecord(rec, privateKey);
    assert.ok(isSigned(signed), 'the signed record carries a sig');
    assert.notEqual(signed.sig, undefined);
    assert.equal(verifyRecord(signed, publicKey), true, 'a valid signature verifies');
    assert.equal(rec.sig, undefined, 'the input record is not mutated');
});

test('tampering a signed field makes verify false', () => {
    const { publicKey, privateKey } = generateKeypair();
    const rec = makeRecord({ op: 'add', key: 'A', set: { title: 'hello' }, note: 'first', by: 'alice', when: 1000 });
    const signed = signRecord(rec, privateKey);
    const tampered = { ...signed, note: 'changed' };
    assert.equal(verifyRecord(tampered, publicKey), false, 'a changed note invalidates the signature');
    const tamperedSet = { ...signed, set: { title: 'evil' } };
    assert.equal(verifyRecord(tamperedSet, publicKey), false, 'a changed set invalidates the signature');
});

test('verifyLedger reports valid counts and no invalid ids', () => {
    const { publicKey, privateKey } = generateKeypair();
    const root = tmpRepo();
    const l = ledgerDef();
    writeLedger(root, l, [
        makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'alice', when: 1000 }),
        makeRecord({ op: 'add', key: 'B', set: { title: 'b' }, by: 'bob', when: 1001 }),
        makeRecord({ op: 'close', key: 'A', set: { status: 'done' }, by: 'alice', when: 1002 }),
    ]);
    const counts = signLedger(root, l, { privateKey, by: 'signer' });
    assert.equal(counts.records, 3);
    assert.equal(counts.signed, 3);
    assert.equal(counts.skipped, 0);

    const res = verifyLedger(root, l, publicKey);
    assert.equal(res.records, 3);
    assert.equal(res.signed, 3);
    assert.equal(res.valid, 3);
    assert.deepEqual(res.invalid, [], 'no record fails verification');

    // Re-signing is idempotent: already-signed records are skipped, none touched.
    const again = signLedger(root, l, { privateKey, by: 'signer' });
    assert.equal(again.signed, 0);
    assert.equal(again.skipped, 3);
});

test('an unsigned record is signed:false, not valid', () => {
    const { publicKey, privateKey } = generateKeypair();
    const unsigned = makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'alice', when: 1000 });
    assert.equal(isSigned(unsigned), false, 'no sig field => not signed');
    assert.equal(verifyRecord(unsigned, publicKey), false, 'an unsigned record never verifies');
    // A signature made with a different key must not validate either.
    const other = generateKeypair();
    const signed = signRecord(unsigned, privateKey);
    assert.equal(verifyRecord(signed, other.publicKey), false, 'a foreign key does not verify');
});
