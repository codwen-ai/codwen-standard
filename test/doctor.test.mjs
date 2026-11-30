// Tests for the fleet-wide ledger doctor.
// The properties that must NOT regress: a clean ledger yields zero findings and
// exit 0; a hand-edited generated view is reported as `stale-view` with a non-zero
// exit code; and the rendered report names both the repo and the finding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanLedgers, scanFleet, readIndex, renderDoctor, doctorExitCode } from '../src/doctor.mjs';
import { makeRecord, appendRecord, readLedger, fold, writeViewFiles, ledgerFile } from '../src/ledger.mjs';

function tmpRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-doctor-'));
    execFileSync('git', ['-C', dir, 'init', '-q']);
    execFileSync('git', ['-C', dir, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'test']);
    return dir;
}

const DEF = {
    id: 't',
    kind: 'tracker',
    path: 'docs/T.ledger.jsonl',
    views: [
        { format: 'csv', path: 'docs/T.csv' },
        { format: 'md', path: 'docs/T.md' },
    ],
};

// Write a registry that declares DEF, append one record, and generate BOTH views
// from a fresh fold - i.e. a ledger that is clean by construction.
function seedClean(root) {
    mkdirSync(join(root, '.agentq'), { recursive: true });
    writeFileSync(join(root, '.agentq', 'ledgers.json'), JSON.stringify({ version: 1, ledgers: [DEF] }), 'utf8');
    appendRecord(root, DEF, makeRecord({ op: 'add', key: 'A', set: { title: 'first', status: 'todo' }, by: 'w' }));
    const { records } = readLedger(ledgerFile(root, DEF));
    const { items } = fold(records);
    writeViewFiles(root, DEF, items);
    return { records, items };
}

test('a repo with a clean ledger has zero findings and exit code 0', () => {
    const root = tmpRepo();
    seedClean(root);
    const report = scanLedgers(root);
    assert.equal(report.ledgers.length, 1);
    assert.equal(report.totals.findings, 0, 'a freshly generated ledger has no findings');
    assert.equal(doctorExitCode(report), 0);
    assert.equal(report.ledgers[0].id, 't');
    assert.equal(report.ledgers[0].kind, 'tracker');
    assert.equal(report.ledgers[0].records, 1);
    assert.equal(report.ledgers[0].items, 1);
});

test('a hand-edited generated view is a stale-view finding with a non-zero exit code', () => {
    const root = tmpRepo();
    seedClean(root);
    // Hand-edit the CSV view, exactly the mistake the generated marker forbids.
    writeFileSync(join(root, 'docs', 'T.csv'), 'ID,Item\nX,hand-edited\n', 'utf8');
    const report = scanLedgers(root);
    const kinds = report.ledgers[0].findings.map((f) => f.kind);
    assert.ok(kinds.includes('stale-view'), `expected stale-view, got ${JSON.stringify(kinds)}`);
    assert.ok(doctorExitCode(report) > 0, 'a stale view must fail the doctor');
    assert.ok(report.totals.findings >= 1);
});

test('renderDoctor names the repo and the finding kind', () => {
    const root = tmpRepo();
    seedClean(root);
    writeFileSync(join(root, 'docs', 'T.csv'), 'ID,Item\nX,hand-edited\n', 'utf8');
    const out = renderDoctor(scanLedgers(root));
    assert.ok(out.includes('T.csv'), 'the report names the offending view');
    assert.ok(out.includes('stale-view'), 'the report names the finding kind');
    assert.ok(out.includes(root.split(/[\\/]/).pop()), 'the report names the repo');
    // ASCII only.
    // eslint-disable-next-line no-control-regex
    assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(out), 'output is ASCII');
});

test('scanFleet maps over roots and sums findings', () => {
    const clean = tmpRepo();
    seedClean(clean);
    const dirty = tmpRepo();
    seedClean(dirty);
    writeFileSync(join(dirty, 'docs', 'T.md'), '# tampered\n', 'utf8');
    const fleet = scanFleet([clean, dirty]);
    assert.equal(fleet.length, 2);
    assert.equal(fleet[0].totals.findings, 0);
    assert.ok(fleet[1].totals.findings >= 1);
    assert.equal(doctorExitCode(fleet), fleet[1].totals.findings);
    const out = renderDoctor(fleet);
    assert.ok(out.includes('2 ledger(s) in 2 repo(s)'));
});

test('readIndex degrades gracefully when the index file is absent', (t) => {
    const prev = process.env.AGENTQ_HOME;
    const home = mkdtempSync(join(tmpdir(), 'codwen-doctor-home-'));
    process.env.AGENTQ_HOME = home;
    t.after(() => {
        if (prev === undefined) delete process.env.AGENTQ_HOME;
        else process.env.AGENTQ_HOME = prev;
    });
    assert.equal(existsSync(join(home, 'trackers', 'index.json')), false);
    const r = readIndex();
    assert.equal(r.missing, true);
    assert.deepEqual(r.repos, []);
    assert.equal(doctorExitCode(r), 0);

    // Present, with one repo carrying a ledgers array -> merged.
    mkdirSync(join(home, 'trackers'), { recursive: true });
    writeFileSync(
        join(home, 'trackers', 'index.json'),
        JSON.stringify({
            version: 1,
            repos: [
                { repo: 'x', root: '/tmp/x', trackers: [], ledgers: [{ id: 't', kind: 'tracker', path: 'docs/T.ledger.jsonl', items: [{ key: 'A' }], findings: [{ kind: 'stale-view', ref: 'docs/T.csv', detail: 'x' }] }] },
                { repo: 'y', root: '/tmp/y', trackers: [] },
            ],
        }),
        'utf8',
    );
    const merged = readIndex();
    assert.equal(merged.repos.length, 1, 'only repos with a ledgers array are merged');
    assert.equal(merged.repos[0].ledgers[0].items, 1);
    assert.equal(doctorExitCode(merged), 1);
});
