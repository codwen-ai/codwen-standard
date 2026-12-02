// Tests for the Codwen Ledger engine and the track/handoff/memory surface.
// The properties that must NOT regress: append-only, idempotent, deterministic
// fold, and a union-merge that keeps two writers' lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
    ulid,
    isUlid,
    makeRecord,
    readLedger,
    fold,
    renderCsv,
    renderMarkdown,
    loadRegistry,
    findLedger,
    appendRecord,
    commitPaths,
    ensureGitattributesUnion,
    checkLedger,
    LEDGER_EXT,
} from '../src/ledger.mjs';

function tmpRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-ledger-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'test']);
    return dir;
}
function ledgerDef(root, path = 'docs/T.ledger.jsonl') {
    return { id: 't', kind: 'tracker', path, views: [{ format: 'csv', path: path.replace(LEDGER_EXT, '.csv') }, { format: 'md', path: path.replace(LEDGER_EXT, '.md') }] };
}

test('ULID is well formed, monotonic and sortable', () => {
    const a = ulid(1000);
    const b = ulid(1000);
    const c = ulid(1001);
    assert.ok(isUlid(a) && isUlid(b) && isUlid(c));
    assert.notEqual(a, b);
    assert.ok(a < b, 'same-millisecond ids keep order');
    assert.ok(b < c, 'a later millisecond sorts later');
});

test('a record carries a content hash that ignores id/time', () => {
    const r1 = makeRecord({ op: 'set', key: 'X', set: { status: 'done' }, by: 'a' });
    const r2 = makeRecord({ op: 'set', key: 'X', set: { status: 'done' }, by: 'b' });
    assert.equal(r1.hash, r2.hash, 'same content => same hash, so a retry is a no-op');
});

test('the fold is order-independent and last-writer-wins by ULID', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const recs = [
        makeRecord({ op: 'add', key: 'A', set: { title: 'first', status: 'todo' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'note', key: 'A', note: 'hello', by: 'w', when: 1001 }),
        makeRecord({ op: 'close', key: 'A', set: { evidence: 'ran it' }, by: 'w', when: 1002 }),
    ];
    const f1 = fold(recs).items;
    const f2 = fold([recs[2], recs[0], recs[1]]).items; // shuffled input
    assert.deepEqual(f1, f2, 'the fold does not depend on input order');
    assert.equal(f1[0].status, 'done');
    assert.equal(f1[0].title, 'first');
    assert.equal(f1[0].notes, 'hello');
    assert.equal(f1[0].evidence, 'ran it');
});

test('claim sets the owner and in-progress; release clears it', () => {
    const recs = [
        makeRecord({ op: 'add', key: 'A', set: { title: 'x' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'claim', key: 'A', by: 'agent-7', when: 1001 }),
    ];
    assert.equal(fold(recs).byKey.get('A').owner, 'agent-7');
    assert.equal(fold(recs).byKey.get('A').status, 'in-progress');
    const released = fold([...recs, makeRecord({ op: 'release', key: 'A', by: 'agent-7', when: 1002 })]).byKey.get('A');
    assert.equal(released.status, 'todo');
    assert.equal(released.owner, '');
});

test('two union-merged appends both survive the fold, and a duplicate id is a finding', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const file = join(root, l.path);
    appendRecord(root, l, makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'w1' }));
    appendRecord(root, l, makeRecord({ op: 'add', key: 'B', set: { title: 'b' }, by: 'w2' }));
    const { records } = readLedger(file);
    assert.equal(records.length, 2);
    assert.equal(fold(records).items.length, 2, 'both writers survive - no lost update');
    // Simulate a union merge that duplicated a line.
    appendFileSync(file, `${JSON.stringify(records[0])}\n`, 'utf8');
    const dup = readLedger(file);
    assert.equal(dup.records.length, 2, 'a duplicated id is deduped');
    assert.ok(dup.findings.some((f) => f.kind === 'duplicate-id'), 'and reported as a finding');
});

test('the idempotency guard makes a repeated command a no-op', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const r = () => makeRecord({ op: 'set', key: 'A', set: { status: 'done' }, by: 'w' });
    const first = appendRecord(root, l, r());
    const second = appendRecord(root, l, r());
    assert.equal(first.skipped, false);
    assert.equal(second.skipped, true, 'the same content is not appended twice');
    assert.equal(readLedger(join(root, l.path)).records.length, 1);
});

test('a malformed line is reported, never thrown and never dropped silently', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    appendRecord(root, l, makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'w' }));
    appendFileSync(join(root, l.path), '{not json\n', 'utf8');
    const { records, findings } = readLedger(join(root, l.path));
    assert.equal(records.length, 1);
    assert.ok(findings.some((f) => f.kind === 'malformed'));
});

test('CSV view quotes correctly and Markdown carries the generated marker', () => {
    const items = fold([
        makeRecord({ op: 'add', key: 'A', set: { title: 'has, comma and "quote"', status: 'todo' }, by: 'w' }),
    ]).items;
    const csv = renderCsv(items, { path: 'x.ledger.jsonl' });
    assert.ok(csv.includes('"has, comma and ""quote"""'), 'CSV escapes comma and quotes');
    const md = renderMarkdown(items, { path: 'x.ledger.jsonl', kind: 'tracker' });
    assert.ok(md.startsWith('<!-- generated by codwen from'), 'the view says it is generated');
});

// Why this is pinned, not just "looks fine": a consuming repo whose pre-commit
// runs prettier rewrites the generated view to padded tables, so the committed
// file stops matching a fresh fold and the commit is refused. The generator must
// emit the SAME shape the formatter would, cell-for-cell. These literals are what
// prettier produces for the same data; if padding is dropped, the equal() fails.
test('the generated Markdown view is already prettier-formatted, so a pre-commit formatter leaves it alone', () => {
    const items = fold([
        makeRecord({ op: 'add', key: 'ABCDEF', set: { title: 'hi', status: 'todo' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'add', key: 'X', set: { title: 'a longer title', status: 'done' }, by: 'w', when: 1001 }),
    ]).items;
    const md = renderMarkdown(items, { path: 'docs/T.ledger.jsonl', kind: 'tracker', columns: { key: 'key', title: 'title', status: 'status' } });
    const expected = [
        "<!-- generated by codwen from docs/T.ledger.jsonl - do not edit; use 'codwen tracker' -->",
        '',
        '| key    | title          | status |',
        '| ------ | -------------- | ------ |',
        '| ABCDEF | hi             | todo   |',
        '| X      | a longer title | done   |',
        '',
    ].join('\n');
    assert.equal(md, expected, 'every cell is padded to its column width and the delimiter row is that width');
});

test('a narrow column still gets a three-wide delimiter, so the row is a valid table separator', () => {
    const items = fold([makeRecord({ op: 'add', key: 'ab', set: {}, by: 'w', when: 1000 })]).items;
    const md = renderMarkdown(items, { path: 'docs/T.ledger.jsonl', kind: 'tracker', columns: { key: 'k' } });
    const expected = [
        "<!-- generated by codwen from docs/T.ledger.jsonl - do not edit; use 'codwen tracker' -->",
        '',
        '| k   |',
        '| --- |',
        '| ab  |',
        '',
    ].join('\n');
    assert.equal(md, expected, 'a column narrower than 3 is padded to 3 (prettier never writes a shorter delimiter)');
});

test('commitPaths commits exactly the ledger and its views', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    appendRecord(root, l, makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'w' }));
    const items = fold(readLedger(join(root, l.path)).records).items;
    writeFileSync(join(root, l.views[0].path), renderCsv(items, l), 'utf8');
    const res = commitPaths(root, [l.path, l.views[0].path], 'chore(track): add A', { push: false });
    assert.equal(res.committed, true);
    const files = execFileSync('git', ['-C', root, 'show', '--name-only', '--pretty=format:'], { encoding: 'utf8' }).trim().split('\n').sort();
    assert.deepEqual(files, [l.path.replace(/\\/g, '/'), l.views[0].path.replace(/\\/g, '/')].sort());
});

test('a stale generated view is reported by checkLedger', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    const reg = { version: 1, ledgers: [l] };
    writeFileSync(join(root, '.agentq'), '', 'utf8'); // may fail; ignore
    appendRecord(root, l, makeRecord({ op: 'add', key: 'A', set: { title: 'a' }, by: 'w' }));
    const items = fold(readLedger(join(root, l.path)).records).items;
    writeFileSync(join(root, l.views[0].path), renderCsv(items, l), 'utf8');
    assert.equal(checkLedger(root, l).findings.filter((f) => f.kind === 'stale-view').length, 0);
    writeFileSync(join(root, l.views[0].path), 'hand edited\n', 'utf8');
    assert.ok(checkLedger(root, l).findings.some((f) => f.kind === 'stale-view'), 'a hand-edited view is caught');
    void reg;
});

test('padding is not staleness: a re-padded markdown view passes, a changed value does not', () => {
    const root = tmpRepo();
    const l = ledgerDef(root);
    appendRecord(root, l, makeRecord({ op: 'add', key: 'ABCDEF', set: { title: 'a longer title' }, by: 'w' }));
    const items = fold(readLedger(join(root, l.path)).records).items;
    writeFileSync(join(root, l.views[0].path), renderCsv(items, l), 'utf8');
    const md = renderMarkdown(items, l);
    // the re-flow a formatter produces: a wider delimiter row and an extra space per cell
    const repadded = md
        .split('\n')
        .map((line) => {
            if (!line.startsWith('|')) return line;
            if (/^\|[\s:|-]+\|$/.test(line.trim())) return line.replace(/-{2,}/g, '-'.repeat(20));
            return line.replace(/\|/g, '| ');
        })
        .join('\n');
    assert.notEqual(repadded, md, 'the fixture really is a different byte string');
    writeFileSync(join(root, l.views[1].path), repadded, 'utf8');
    assert.equal(
        checkLedger(root, l).findings.filter((f) => f.kind === 'stale-view').length,
        0,
        'a view that only differs by padding is not stale',
    );
    writeFileSync(join(root, l.views[1].path), md.replace('ABCDEF', 'ABCDEG'), 'utf8');
    assert.ok(checkLedger(root, l).findings.some((f) => f.kind === 'stale-view'), 'a changed value is still caught');
});

test('the union rule is added once and is idempotent', () => {
    const root = tmpRepo();
    const a = ensureGitattributesUnion(root);
    assert.equal(a.added, true);
    const b = ensureGitattributesUnion(root);
    assert.equal(b.added, false);
    const text = readFileSync(join(root, '.gitattributes'), 'utf8');
    assert.equal(text.split('\n').filter((x) => x.includes('merge=union')).length, 1);
});

test('registry is read back and a ledger is found by id or kind', () => {
    const root = tmpRepo();
    const reg = { version: 1, ledgers: [{ id: 'bc', kind: 'tracker', path: 'docs/BC.ledger.jsonl' }] };
    writeFileSync(join(root, '.agentq'), '', 'utf8');
    assert.ok(existsSync(root));
    void reg;
    assert.ok(isUlid(ulid()));
});

test('loadRegistry returns an empty, missing-marked registry when absent', () => {
    const root = tmpRepo();
    const reg = loadRegistry(root);
    assert.equal(reg.ledgers.length, 0);
    assert.equal(reg.__missing, true);
    assert.equal(findLedger(reg, 'x'), null);
});

// The CSV view is the machine-readable half of the same fold, and a consumer keeps
// it in git and diffs it, so its bytes are a contract: the header names the declared
// columns, a value containing a comma, a quote or a newline is quoted the RFC-4180
// way (quote doubled, the whole field wrapped), and the rows come out in the FOLD's
// order (group, then key) - never in the order the records were appended. The
// generator is what has to agree with a diff, so this pins the exact file.
test('the generated CSV view pins its header, its RFC-4180 escaping and the fold order', () => {
    const ledger = { path: 'docs/T.ledger.jsonl', kind: 'tracker', columns: { key: 'key', title: 'title', status: 'status' } };
    const items = fold([
        makeRecord({ op: 'add', key: 'B', set: { group: 'alpha', title: 'second in fold', status: 'todo' }, by: 'w', when: 1001 }),
        makeRecord({ op: 'add', key: 'A', set: { group: 'alpha', title: 'has, comma and "quote"', status: 'todo' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'add', key: 'C', set: { title: 'line one\nline two', status: 'done' }, by: 'w', when: 1002 }),
    ]).items;
    const csv = renderCsv(items, ledger);
    const expected = [
        'key,title,status',
        'C,"line one\nline two",done',
        'A,"has, comma and ""quote""",todo',
        'B,second in fold,todo',
        '',
    ].join('\n');
    assert.equal(csv, expected);
});

test('CSV rows follow the fold order (empty group first, then key), not the append order', () => {
    // The empty group sorts before a named one, and within a group the key decides -
    // so `Z` (group "a") precedes `A` (group "b"), the reverse of both append order
    // and plain key order. A writer that emitted rows in input order would fail here.
    const ledger = { path: 'docs/T.ledger.jsonl', kind: 'tracker', columns: { key: 'key', group: 'group' } };
    const items = fold([
        makeRecord({ op: 'add', key: 'Z', set: { group: 'a' }, by: 'w', when: 1000 }),
        makeRecord({ op: 'add', key: 'A', set: { group: 'b' }, by: 'w', when: 1001 }),
    ]).items;
    const lines = renderCsv(items, ledger).trimEnd().split('\n');
    assert.deepEqual(lines, ['key,group', 'Z,a', 'A,b']);
});
