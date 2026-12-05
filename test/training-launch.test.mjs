// Tests for the corpus-licence gate (`training.launch`, tracker row CC-7.2): a training launch whose
// corpus has no declared licence, or one that is not accepted, must be REFUSED - not warned.
//
// The contract:
//   - `training.launch` ships `corpus-declared` (the launch declaration exists) and `corpus-licence`
//     (every corpus declares a licence from the accepted set) with stable codes;
//   - `corpus-licence` VALIDATES the launch declaration: each corpus names a licence from the accepted
//     set, under `licence` OR `license`, and the FAILING corpus is named in the message;
//   - it fails CLOSED: a corpus with no licence, an empty/blank licence or an unknown id all FAIL
//     (never a silent pass), and an empty corpus list FAILS;
//   - the gate BLOCKS: with the facet escalated (`--strict`) the CLI exits non-zero, and the SAME
//     manifest without the licence field flips the exit code - the mutation this pins;
//   - the shipped template and its scaffold satisfy the declared rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { loadCatalog, validateCatalog } from '../src/catalog.mjs';
import { runCheck, evalRule } from '../src/checks.mjs';
import { createGlobber, buildFileList } from '../src/glob.mjs';

const BIN = fileURLToPath(new URL('../bin/codwen.mjs', import.meta.url));

const roots = [];
function mkroot(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  roots.push(d);
  return d;
}
function write(root, rel, text = '') {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
test.after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

const catalog = loadCatalog();
const facet = catalog.byId.get('training.launch');
const checkById = new Map(facet.checks.map((c) => [c.id, c]));

async function runRoot(root, checkId) {
  const files = await buildFileList(root);
  return runCheck(checkById.get(checkId), { root, glob: createGlobber(root, { files }) });
}

const manifest = (corpora) => ({ launch: 'fx-sft', corpora });

/** A training repository whose launch declaration lists `corpora`. */
function launchRepo(decl) {
  const root = mkroot('codwen-launch-');
  write(root, 'package.json', '{}\n');
  write(root, 'codwen.training-launch.json', `${JSON.stringify(decl, null, 2)}\n`);
  return root;
}

/** Run the real CLI against a fixture root, escalated, and capture the exit code. */
function cli(root) {
  const res = spawnSync(
    process.execPath,
    [BIN, 'check', '--root', root, '--profile', 'ai-training', '--facet', 'training.launch', '--strict'],
    { encoding: 'utf8' },
  );
  return { code: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

// --- the shipped facet -----------------------------------------------------------------------------

test('training.launch ships the corpus-licence gate with stable codes', () => {
  assert.ok(facet, 'training.launch must be in the shipped catalog');
  assert.ok(checkById.has('corpus-declared'), 'corpus-declared must exist');
  assert.ok(checkById.has('corpus-licence'), 'corpus-licence must exist');
  assert.equal(checkById.get('corpus-licence').code, 'CX-TLN-002');
  assert.equal(checkById.get('corpus-licence').type, 'json-rules');
  assert.equal(checkById.get('corpus-declared').code, 'CX-TLN-001');
  assert.ok(facet.appliesTo.surfaces.includes('lab'), 'the gate belongs to the lab/service surfaces');
  assert.equal(validateCatalog(catalog).ok, true, 'the catalog must validate');
});

// --- behaviour: a declared, accepted licence passes ------------------------------------------------

test('corpus-licence passes a launch whose corpora declare accepted licences', async () => {
  const res = await runRoot(
    launchRepo(manifest([{ id: 'fineweb-ro', licence: 'ODC-By-1.0' }, { id: 'internal-instructions', licence: 'proprietary' }])),
    'corpus-licence',
  );
  assert.equal(res.status, 'pass', JSON.stringify(res));
});

test('corpus-licence accepts the US spelling `license`', async () => {
  const res = await runRoot(launchRepo(manifest([{ id: 'us-spelling', license: 'Apache-2.0' }])), 'corpus-licence');
  assert.equal(res.status, 'pass', JSON.stringify(res));
});

test('corpus-licence extends the codai corpus policy: its lower-case class ids pass, its prohibited ones fail', async () => {
  const pass = await runRoot(
    launchRepo(
      manifest([
        { id: 'ro-wiki', licence: 'cc-by-sa-4.0' },
        { id: 'gutenberg-ro', licence: 'public-domain' },
        { id: 'arxiv-records', licence: 'arxiv-metadata' },
      ]),
    ),
    'corpus-licence',
  );
  assert.equal(pass.status, 'pass', JSON.stringify(pass));
  for (const prohibited of ['cc-by-nc-4.0', 'cc-by-nd-4.0', 'unknown-third-party', 'tdm-opted-out', 'all-rights-reserved']) {
    const res = await runRoot(launchRepo(manifest([{ id: 'p', licence: prohibited }])), 'corpus-licence');
    assert.equal(res.status, 'fail', `${prohibited} must be refused`);
  }
});

// --- behaviour: fail CLOSED on a missing / empty / unknown licence ---------------------------------

test('corpus-licence FAILS (naming the corpus) when a corpus declares no licence', async () => {
  const res = await runRoot(
    launchRepo(manifest([{ id: 'fineweb-ro', licence: 'ODC-By-1.0' }, { id: 'mystery-dump' }])),
    'corpus-licence',
  );
  assert.equal(res.status, 'fail');
  assert.match(res.message, /mystery-dump/, 'the offending corpus must be named');
  assert.match(res.message, /licence|license/i);
});

test('corpus-licence FAILS a corpus whose licence is not accepted', async () => {
  const res = await runRoot(launchRepo(manifest([{ id: 'research-set', licence: 'CC-BY-NC-4.0' }])), 'corpus-licence');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /research-set/);
  assert.match(res.message, /CC-BY-NC-4\.0/);
});

test('corpus-licence treats a blank licence as undeclared (fail closed)', async () => {
  const res = await runRoot(launchRepo(manifest([{ id: 'blank', licence: '   ' }])), 'corpus-licence');
  assert.equal(res.status, 'fail');
  assert.match(res.message, /blank/);
});

test('corpus-licence FAILS a launch that lists no corpus', async () => {
  const res = await runRoot(launchRepo(manifest([])), 'corpus-licence');
  assert.equal(res.status, 'fail');
});

test('corpus-licence reports info (never a pass) when the declaration is absent; corpus-declared fails', async () => {
  const root = mkroot('codwen-launch-none-');
  write(root, 'package.json', '{}\n');
  const info = await runRoot(root, 'corpus-licence');
  assert.equal(info.status, 'info', 'a missing declaration must not be claimed as a pass');
  assert.equal((await runRoot(root, 'corpus-declared')).status, 'fail');
});

// --- the rule engine, directly ---------------------------------------------------------------------

test('evalRule: eachInSet requires membership and names the offender', () => {
  const rule = { kind: 'eachInSet', pointer: '/corpora', keys: ['licence', 'license'], values: ['MIT', 'CC-BY-4.0'] };
  assert.equal(evalRule({ corpora: [{ id: 'a', licence: 'MIT' }, { id: 'b', license: 'CC-BY-4.0' }] }, rule).ok, true);

  const missing = evalRule({ corpora: [{ id: 'c' }] }, rule);
  assert.equal(missing.ok, false);
  assert.match(missing.why, /\bc\b/);

  const bad = evalRule({ corpora: [{ id: 'd', licence: 'NOPE' }] }, rule);
  assert.equal(bad.ok, false);
  assert.match(bad.why, /NOPE/);

  assert.equal(evalRule({ corpora: 'not an array' }, rule).ok, false, 'a non-array must fail');
  assert.equal(evalRule({}, rule).ok, false, 'an absent list must fail');

  assert.equal(evalRule({ corpora: [{ id: 'e', licence: 'mit' }] }, rule).ok, false, 'exact match by default');
  const folded = { ...rule, ignoreCase: true };
  assert.equal(evalRule({ corpora: [{ id: 'e', licence: ' mit ' }] }, folded).ok, true, 'ignoreCase folds case and trims');
  assert.equal(evalRule({ corpora: [{ id: 'f', licence: 'cc-by-nc-4.0' }] }, folded).ok, false);
});

// --- the gate BLOCKS (the mutation this pins) ------------------------------------------------------

test('the gate blocks: the CLI exits 1 for a corpus with no licence, 0 with one', () => {
  // The SAME manifest, with and without the licence field, so the licence is what the exit code pins.
  const ok = cli(launchRepo(manifest([{ id: 'fineweb-ro', licence: 'ODC-By-1.0' }])));
  assert.equal(ok.code, 0, ok.out);

  const bad = cli(launchRepo(manifest([{ id: 'fineweb-ro' }])));
  assert.equal(bad.code, 1, bad.out);
});

// --- the shipped template + scaffold ---------------------------------------------------------------

test('the shipped template satisfies every declared rule', () => {
  const tmpl = JSON.parse(readFileSync(new URL('../templates/codwen.training-launch.json', import.meta.url), 'utf8'));
  for (const rule of checkById.get('corpus-licence').rules) {
    const v = evalRule(tmpl, rule);
    assert.equal(v.ok, true, `template fails rule ${rule.kind}${rule.pointer ? ` ${rule.pointer}` : ''}: ${v.why}`);
  }
});

test('the scaffold names the template that exists', () => {
  const entry = (facet.scaffold ?? []).find((s) => s.id === 'corpus-declared');
  assert.ok(entry, 'a scaffold entry for corpus-declared must exist');
  assert.equal(entry.template, 'codwen.training-launch.json');
  assert.equal(entry.to, 'codwen.training-launch.json');
});
