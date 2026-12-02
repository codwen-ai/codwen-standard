// The ledger CLI must never accept a flag it does not read: `track set --id X
// --notes "prose"` used to exit 0 and write the prose nowhere. These tests drive
// the real binary, because the silent no-op lived in argument parsing, not in the
// engine - a unit test of the fold could never have caught it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'codwen.mjs');

// A repo with one tracker ledger declared, no registry write needed.
function repo() {
    const dir = mkdtempSync(join(tmpdir(), 'codwen-flags-'));
    mkdirSync(join(dir, '.agentq'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(
        join(dir, '.agentq', 'ledgers.json'),
        JSON.stringify({ version: 1, ledgers: [{ id: 't', kind: 'tracker', path: 'docs/T.ledger.jsonl', views: [] }] }, null, 2),
    );
    writeFileSync(join(dir, 'docs', 'T.ledger.jsonl'), '');
    return dir;
}
function cli(cwd, args) {
    return spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' });
}

test('an unknown flag is rejected and names the flag, the command and --evidence', () => {
    const r = cli(repo(), ['track', 'set', '--id', 'N-024', '--notes', 'some prose']);
    assert.notEqual(r.status, 0, 'a --notes flag must not exit 0');
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /--notes/);
    assert.match(out, /'set'/);
    assert.match(out, /accepts:/);
    assert.match(out, /--evidence/, 'the message tells the reader where the prose belongs');
});

test('--evidence on set is accepted and reads back through list --json', () => {
    const root = repo();
    const set = cli(root, ['track', 'set', '--id', 'N-024', '--evidence', 'ran it', '--no-commit']);
    assert.equal(set.status, 0, `${set.stdout}${set.stderr}`);
    const list = cli(root, ['track', 'list', '--json']);
    assert.equal(list.status, 0, `${list.stdout}${list.stderr}`);
    const item = JSON.parse(list.stdout).find((i) => i.key === 'N-024');
    assert.equal(item.evidence, 'ran it');
});

test('documented invocations keep working: init, add, list', () => {
    const root = mkdtempSync(join(tmpdir(), 'codwen-flags-init-'));
    assert.equal(cli(root, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    assert.equal(cli(root, ['track', 'add', '--tracker', 't', '--id', 'A-1', '--title', 'first', '--no-commit']).status, 0, 'add');
    const list = cli(root, ['track', 'list', '--tracker', 't', '--json']);
    assert.equal(list.status, 0, 'list');
    assert.equal(JSON.parse(list.stdout)[0].key, 'A-1');
});

test('--help on a ledger command explains the surface and exits 0', () => {
    const r = cli(repo(), ['track', '--help']);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /codwen track/);
});

// The shim resolves the CLI by trying, in order: $CODWEN_STANDARD, a local
// @codwen/standard, `npm root -g`, then two homedir()-based fallbacks. The last
// step called homedir() WITHOUT importing node:os, so whenever the earlier steps
// missed (no local install, npm absent from PATH) the shim threw
// `ReferenceError: homedir is not defined` instead of the intended "not found".
// A generated shim and the committed copies must agree with the generator.
test('a shim that calls homedir() imports it from node:os (generated and committed)', () => {
    const gen = mkdtempSync(join(tmpdir(), 'codwen-flags-shim-'));
    assert.equal(cli(gen, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    const root = join(dirname(BIN), '..');
    const shims = [
        join(gen, 'scripts', 'track.mjs'),
        join(root, 'scripts', 'track.mjs'),
        join(root, 'scripts', 'codwen.mjs'),
        join(root, 'scripts', 'check-ledger.mjs'),
    ];
    for (const file of shims) {
        const src = readFileSync(file, 'utf8');
        if (!/\bhomedir\(/.test(src)) continue;
        assert.match(
            src,
            /import \{[^}]*\bhomedir\b[^}]*\} from 'node:os'/,
            `${file} calls homedir(), so it must import it from node:os or the fallback path is a ReferenceError`,
        );
    }
});
