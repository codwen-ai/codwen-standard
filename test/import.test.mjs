// Tests for the one-shot CSV/Markdown tracker import into a ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseCsv, parseMdTables, planImport, applyImport } from '../src/import.mjs';
import { readLedger, fold, ledgerFile } from '../src/ledger.mjs';

function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-import-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 't']);
    return dir;
}
const LEDGER = { id: 't', kind: 'tracker', path: 'docs/T.ledger.jsonl', views: [{ format: 'csv', path: 'docs/T.csv' }] };
function writeRegistry(root, trackers) {
    mkdirSync(join(root, '.agentq'), { recursive: true });
    writeFileSync(join(root, '.agentq', 'trackers.json'), JSON.stringify({ version: 1, trackers }, null, 2));
}
function write(root, rel, text) {
    mkdirSync(join(root, rel.split(/[\\/]/).slice(0, -1).join('/')), { recursive: true });
    writeFileSync(join(root, rel), text, 'utf8');
}

test('parseCsv handles quotes, commas and CRLF', () => {
    const rows = parseCsv('a,b\r\n"x,1","q""q"\r\n');
    assert.deepEqual(rows[0], ['a', 'b']);
    assert.deepEqual(rows[1], ['x,1', 'q"q']);
});

test('parseMdTables reads a GFM table and its heading group', () => {
    const md = '## Epic A\n| ID | Item | Status |\n| --- | --- | --- |\n| A-1 | one | todo |\n| A-2 | two | done |\n';
    const t = parseMdTables(md);
    assert.equal(t.length, 1);
    assert.deepEqual(t[0].header, ['ID', 'Item', 'Status']);
    assert.equal(t[0].rows.length, 2);
    assert.equal(t[0].group, 'Epic A');
});

test('a CSV tracker imports to ledger records, idempotently', () => {
    const root = repo();
    writeRegistry(root, [
        {
            id: 'plan',
            file: 'docs/PLAN.csv',
            format: 'csv',
            columns: { id: 'ID', title: 'Item', status: 'Status', group: 'Area' },
            status: { map: { WIP: 'in-progress', DONE: 'done', todo: 'todo' } },
        },
    ]);
    write(root, 'docs/PLAN.csv', 'ID,Item,Status,Area\nP-1,first,WIP,Core\nP-2,second,DONE,Core\n');
    const plan = planImport(root, LEDGER);
    assert.equal(plan.records.length, 2);
    assert.equal(applyImport(root, LEDGER, {}).applied, 2);
    const items = fold(readLedger(ledgerFile(root, LEDGER)).records).items;
    assert.equal(items.length, 2);
    assert.equal(items.find((i) => i.key === 'P-1').status, 'in-progress');
    assert.equal(items.find((i) => i.key === 'P-1').group, 'Core');
    assert.equal(applyImport(root, LEDGER, {}).applied, 0, 're-run imports nothing');
});

test('a Markdown tracker with a mapped id column imports; an unrelated table is ignored', () => {
    const root = repo();
    writeRegistry(root, [
        { id: 'm', file: 'docs/M.md', format: 'md', columns: { id: 'ID', title: 'Item', status: 'Status' }, status: { map: { todo: 'todo', done: 'done' } } },
    ]);
    write(
        root,
        'docs/M.md',
        '## S1\n| ID | Item | Status |\n| --- | --- | --- |\n| M-1 | one | todo |\n\n| Other | X |\n| --- | --- |\n| y | z |\n',
    );
    const plan = planImport(root, LEDGER);
    assert.equal(plan.records.length, 1, 'only the table with the id column imports');
    assert.equal(plan.records[0].key, 'M-1');
});

test('a key declared by two trackers is qualified with its tracker id, so neither row is dropped', () => {
    const root = repo();
    const cols = { id: 'ID', title: 'Item', status: 'Status' };
    writeRegistry(root, [
        { id: 'alpha', file: 'docs/A.csv', format: 'csv', columns: cols, status: { map: { todo: 'todo', done: 'done' } } },
        { id: 'beta', file: 'docs/B.csv', format: 'csv', columns: cols, status: { map: { todo: 'todo', done: 'done' } } },
    ]);
    write(root, 'docs/A.csv', 'ID,Item,Status\nE3,alpha row,todo\nUNIQ,alpha unique,todo\n');
    write(root, 'docs/B.csv', 'ID,Item,Status\nE3,beta row,done\n');
    const plan = planImport(root, LEDGER);
    assert.deepEqual(
        plan.records.map((r) => r.key).sort(),
        ['UNIQ', 'alpha:E3', 'beta:E3'],
        'the colliding key is qualified with its tracker id; a unique key is left untouched',
    );
    assert.equal(plan.skipped, 0, 'no row is dropped to a collision');
    assert.equal(applyImport(root, LEDGER, {}).applied, 3);
    const items = fold(readLedger(ledgerFile(root, LEDGER)).records).items;
    assert.equal(items.length, 3);
    assert.equal(items.find((i) => i.key === 'beta:E3').title, 'beta row');
    assert.equal(items.find((i) => i.key === 'alpha:E3').status, 'todo');
    assert.equal(applyImport(root, LEDGER, {}).applied, 0, 're-run imports nothing');
});

test('a free-text status with a qualifier is canonicalised and the whole cell is kept as a note', () => {
    const root = repo();
    writeRegistry(root, [{ id: 'p', file: 'docs/P.csv', format: 'csv', columns: { id: 'ID', title: 'Item', status: 'Status' } }]);
    write(root, 'docs/P.csv', 'ID,Item,Status\nF22,drive,"done (env-gated, needs console setup)"\nF24,sharp,done; PDF deferred\n');
    const plan = planImport(root, LEDGER);
    assert.equal(plan.records.find((r) => r.key === 'F22').set.status, 'done');
    assert.match(plan.records.find((r) => r.key === 'F22').note, /env-gated, needs console setup/);
    assert.equal(plan.records.find((r) => r.key === 'F24').set.status, 'done');
    assert.equal(applyImport(root, LEDGER, {}).applied, 2);
    const f = fold(readLedger(ledgerFile(root, LEDGER)).records);
    assert.equal(f.findings.length, 0, 'a qualified legacy cell no longer raises an unknown-status finding');
    const it = f.items.find((i) => i.key === 'F22');
    assert.equal(it.status, 'done');
    assert.match(it.notes, /needs console setup/, 'the qualifier survives as a note');
});

test('a status that matches no known value is left exactly as authored, so bad data stays visible', () => {
    const root = repo();
    writeRegistry(root, [{ id: 'p', file: 'docs/P.csv', format: 'csv', columns: { id: 'ID', title: 'Item', status: 'Status' } }]);
    write(root, 'docs/P.csv', 'ID,Item,Status\nX-1,x,banana\n');
    const plan = planImport(root, LEDGER);
    assert.equal(plan.records[0].set.status, 'banana');
    assert.equal(plan.records[0].note, undefined);
    applyImport(root, LEDGER, {});
    const f = fold(readLedger(ledgerFile(root, LEDGER)).records);
    assert.equal(f.findings.length, 1, 'an unrecognised status is still flagged, never guessed away');
});
