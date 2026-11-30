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
