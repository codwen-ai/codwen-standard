// The ledger CLI must never accept a flag it does not read: `track set --id X
// --notes "prose"` used to exit 0 and write the prose nowhere. These tests drive
// the real binary, because the silent no-op lived in argument parsing, not in the
// engine - a unit test of the fold could never have caught it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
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
            // Quote-agnostic: the property is that node:os is imported and names
            // homedir. The shims are emitted in the formatter-default style
            // (double quotes, see the formatter-stability test below), so pinning
            // a single quote here would test the style, not the property.
            /import \{[^}]*\bhomedir\b[^}]*\} from ["']node:os["']/,
            `${file} calls homedir(), so it must import it from node:os or the fallback path is a ReferenceError`,
        );
    }
});

// The shims are committed by every consumer, so their text must be what a
// consumer's formatter already produces. The shipped style is Prettier's DEFAULT
// set - double quotes, semicolons, 2-space indent, 80 columns - plus the blank
// line after the import block that Biome's organize-imports wants and Prettier
// keeps.
//
// Both tools cannot be satisfied at once, and that is measured, not assumed:
// Prettier defaults to a 2-space indent while Biome defaults to TABS (and ignores
// .editorconfig unless told otherwise), so no single file is a fixed point of
// both bare configs. Prettier's default was chosen because it is also the common
// explicit setting; Biome is clean once it is configured for 2 spaces, which is
// what the consumers do. docs/ledger.md states this and gives both remedies.
//
// Deliberately NOT this repository's own source style (4 spaces, single quotes):
// the shims are a consumer artefact, and no formatter default matches a hand
// style. These assertions are the dependency-free half of the contract - they
// fail on the regression that actually shipped (a shim the consumer's linter
// rewrote), and on a drift between the committed copies and the generator.

// Strip comments so a legitimate prose apostrophe cannot hide a code defect, and
// so the quote assertion speaks about CODE. The shims contain no template
// literals, so tracking double quotes is exact for them.
function codeOnly(text) {
    const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, '');
    const out = [];
    for (const line of withoutBlocks.split('\n')) {
        let inString = false;
        let cut = -1;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '\\') {
                i++;
                continue;
            }
            if (c === '"') {
                inString = !inString;
                continue;
            }
            if (!inString && c === '/' && line[i + 1] === '/') {
                cut = i;
                break;
            }
        }
        out.push(cut === -1 ? line : line.slice(0, cut));
    }
    return out.join('\n');
}

test('every shim ships in the formatter-default style (Prettier defaults + the organize-imports blank line)', () => {
    const gen = mkdtempSync(join(tmpdir(), 'codwen-style-'));
    assert.equal(cli(gen, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    const root = join(dirname(BIN), '..');
    const artefacts = [
        ['generated track', join(gen, 'scripts', 'track.mjs')],
        ['generated codwen', join(gen, 'scripts', 'codwen.mjs')],
        ['generated check-ledger', join(gen, 'scripts', 'check-ledger.mjs')],
        ['committed track', join(root, 'scripts', 'track.mjs')],
        ['committed codwen', join(root, 'scripts', 'codwen.mjs')],
        ['committed check-ledger', join(root, 'scripts', 'check-ledger.mjs')],
        ['template track', join(root, 'templates', 'scripts', 'track.mjs')],
        ['template codwen', join(root, 'templates', 'scripts', 'codwen.mjs')],
    ];
    for (const [label, file] of artefacts) {
        const text = readFileSync(file, 'utf8');
        assert.ok(!text.includes('\r'), `${label}: must be LF, not CRLF`);
        assert.ok(text.endsWith('\n'), `${label}: must end with a newline`);
        assert.ok(
            !codeOnly(text).includes("'"),
            `${label}: code must use double quotes (a single quote outside a comment was found)`,
        );
        const lines = text.split('\n');
        lines.forEach((line, i) => {
            assert.ok(line.length <= 80, `${label} line ${i + 1} is ${line.length} columns (max 80): ${JSON.stringify(line)}`);
            assert.ok(!line.includes('\t'), `${label} line ${i + 1} contains a tab`);
            const indent = line.match(/^ */)[0].length;
            assert.equal(indent % 2, 0, `${label} line ${i + 1} indent ${indent} is not a multiple of 2`);
            assert.ok(!/ $/.test(line), `${label} line ${i + 1} has trailing whitespace`);
        });
        const imports = lines.map((l, i) => (/^import\b/.test(l) ? i : -1)).filter((i) => i >= 0);
        assert.ok(imports.length > 0, `${label}: expected an import block`);
        assert.equal(
            lines[imports[imports.length - 1] + 1],
            '',
            `${label}: a blank line must follow the import block (organize-imports)`,
        );
    }
});

test('the committed shims and the templates are byte-identical to the generator output', () => {
    const root = join(dirname(BIN), '..');
    const gen = mkdtempSync(join(tmpdir(), 'codwen-drift-'));
    assert.equal(cli(gen, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    const pairs = [
        ['scripts/track.mjs', join(root, 'scripts', 'track.mjs'), join(gen, 'scripts', 'track.mjs')],
        ['scripts/codwen.mjs', join(root, 'scripts', 'codwen.mjs'), join(gen, 'scripts', 'codwen.mjs')],
        ['scripts/check-ledger.mjs', join(root, 'scripts', 'check-ledger.mjs'), join(gen, 'scripts', 'check-ledger.mjs')],
        ['templates/scripts/codwen.mjs', join(root, 'templates', 'scripts', 'codwen.mjs'), join(gen, 'scripts', 'codwen.mjs')],
        ['templates/scripts/check-ledger.mjs', join(root, 'templates', 'scripts', 'check-ledger.mjs'), join(gen, 'scripts', 'check-ledger.mjs')],
    ];
    for (const [label, committed, generated] of pairs) {
        assert.equal(readFileSync(committed, 'utf8'), readFileSync(generated, 'utf8'), `${label} drifted from the generator`);
    }
    // The track template carries the kind as a placeholder; nothing else may differ,
    // so the dead-by-default template can never drift from the live writer.
    const template = readFileSync(join(root, 'templates', 'scripts', 'track.mjs'), 'utf8');
    const generatedTrack = readFileSync(join(gen, 'scripts', 'track.mjs'), 'utf8');
    assert.equal(
        template.replaceAll('__KIND__', 'track'),
        generatedTrack,
        'templates/scripts/track.mjs drifted from the generator output',
    );
});

// `.prettierignore` must cover every generated file, not only the fold views: a
// shim is regenerated by `codwen track init`, so a formatter's rewrite would come
// back on the next run. A shim the ignore file omits is the regression this pins.
test('init ignores every generated file, and a second init adds nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'codwen-ignore-'));
    assert.equal(cli(root, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    const ignore = join(root, '.prettierignore');
    assert.ok(existsSync(ignore), 'init must write a .prettierignore');
    const first = readFileSync(ignore, 'utf8');
    const lines = first.split('\n').map((l) => l.trim());
    for (const generated of ['scripts/track.mjs', 'scripts/codwen.mjs', 'scripts/check-ledger.mjs']) {
        assert.ok(lines.includes(generated), `.prettierignore must list ${generated}`);
    }
    // Idempotent: a second init must not grow the file or re-add a line.
    const again = cli(root, ['track', 'init', '--ledger', 't']);
    assert.equal(again.status, 0, 'second init');
    assert.equal(readFileSync(ignore, 'utf8'), first, 'a second init must not change .prettierignore');
    assert.match(again.stdout, /prettierignore: 0 path\(s\) added/, 'a second init must add nothing');
});

// init has TWO paths: the ledger is new, or it is already declared and init only
// refreshes the generated files. They call the ignore writer separately, so one
// can lose a shim while the other keeps it - measured: a mutation that dropped a
// shim from the "already declared" call site survived the test above.
test('re-init restores a generated file the ignore list lost', () => {
    const root = mkdtempSync(join(tmpdir(), 'codwen-ignore2-'));
    assert.equal(cli(root, ['track', 'init', '--ledger', 't']).status, 0, 'init');
    const ignore = join(root, '.prettierignore');
    const trimmed = readFileSync(ignore, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== 'scripts/check-ledger.mjs')
        .join('\n');
    writeFileSync(ignore, trimmed, 'utf8');
    assert.ok(!readFileSync(ignore, 'utf8').includes('scripts/check-ledger.mjs'), 'precondition: the line is gone');

    const reinit = cli(root, ['track', 'init', '--ledger', 't']);
    assert.equal(reinit.status, 0, 're-init');
    assert.match(reinit.stdout, /already declared/, 'precondition: this is the "already declared" path');
    const lines = readFileSync(ignore, 'utf8').split('\n').map((l) => l.trim());
    for (const generated of ['scripts/track.mjs', 'scripts/codwen.mjs', 'scripts/check-ledger.mjs']) {
        assert.ok(lines.includes(generated), `re-init must restore ${generated}`);
    }
});
