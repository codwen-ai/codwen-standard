// Guard for the generator's templates: a spawn-like call that omits `windowsHide` flashes a console
// window on Windows, and the generated shims run on every `codwen` invocation and from git hooks, so a
// consumer cannot fix it by hand (init regenerates the file). The guard lives in
// src/template-guard.mjs; this file proves it (a) passes on the shipped templates and this repository's
// own generated shims, and (b) FAILS when `windowsHide` is removed from a fixture - a guard that could
// not fail would pin nothing.
import test from 'node:test';
import assert from 'node:assert/strict';

import { guardSources, guardSourcesFromPackage, unhiddenSpawns, childProcessBindings } from '../src/template-guard.mjs';
import { PACKAGE_ROOT } from '../src/catalog.mjs';

const CP_IMPORT = 'import { spawnSync } from "node:child_process";\n';

test('a spawn that omits windowsHide is a finding, and adding it clears the finding', () => {
  // NON-VACUITY: the SAME call is exercised twice, differing only by the flag, so the assertion cannot
  // pass because the scanner reports nothing for every input.
  const bad = `${CP_IMPORT}const r = spawnSync(process.execPath, args, { stdio: "inherit" });\n`;
  const good = `${CP_IMPORT}const r = spawnSync(process.execPath, args, { stdio: "inherit", windowsHide: true });\n`;

  assert.equal(unhiddenSpawns(bad).length, 1, 'the call without windowsHide must be reported');
  assert.equal(unhiddenSpawns(bad)[0].name, 'spawnSync');
  assert.equal(unhiddenSpawns(good).length, 0, 'the identical call WITH windowsHide must pass');
});

test('the detected line number points at the call, not the file start', () => {
  const text = `${CP_IMPORT}\nconst r = spawnSync("x", [], { stdio: "inherit" });\n`;
  const found = unhiddenSpawns(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 3, 'the call is on line 3');
});

test('execFileSync and the namespace form are both covered', () => {
  const named = `import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['status'], { encoding: 'utf8' });\n`;
  assert.equal(unhiddenSpawns(named).length, 1, 'execFileSync must be judged like spawnSync');

  const namespaced = `import * as cp from 'node:child_process';\ncp.spawn('a', [], { stdio: 'ignore' });\n`;
  assert.equal(unhiddenSpawns(namespaced).length, 1, 'a namespaced call must be judged too');
  const namespacedGood = `import * as cp from 'node:child_process';\ncp.spawn('a', [], { stdio: 'ignore', windowsHide: true });\n`;
  assert.equal(unhiddenSpawns(namespacedGood).length, 0);
});

test('a RegExp .exec(...) is NOT mistaken for child_process.exec', () => {
  // icon-sizes.mjs does exactly this. A file with no child_process import has no spawn calls to judge,
  // and even WITH the import, a method call (`re.exec(...)`, preceded by `.`) is never a bare call.
  const regexOnly = 'const m = /^(\\d+)x(\\d+)\\.png$/.exec(name);\n';
  assert.equal(unhiddenSpawns(regexOnly).length, 0, 'no child_process import: nothing to judge');

  const withImport = `import { exec } from 'node:child_process';\nconst m = /x/.exec(name);\nexec('echo hi', (e, o) => o);\n`;
  const found = unhiddenSpawns(withImport);
  assert.equal(found.length, 1, 'only the real exec(...) call is a finding, not the RegExp .exec');
  assert.equal(found[0].name, 'exec');
});

test('child_processBindings reads named, aliased and namespace imports', () => {
  assert.deepEqual([...childProcessBindings(CP_IMPORT).names], ['spawnSync']);
  assert.deepEqual([...childProcessBindings(`import { spawn as s } from 'node:child_process';`).names], ['s']);
  assert.equal(childProcessBindings(`import * as cp from 'child_process';`).namespace, 'cp');
  assert.equal(childProcessBindings('const x = 1;').names.size, 0);
});

test('every shipped template and generated shim sets windowsHide on every child_process call', () => {
  // The real check: the scanner runs over templates/** plus this repository's own generated shims. A new
  // template is covered without an edit here, because guardSourcesFromPackage walks the tree.
  const findings = guardSources(guardSourcesFromPackage(PACKAGE_ROOT));
  assert.deepEqual(
    findings,
    [],
    `these child_process calls would flash a console window on Windows: ${findings.map((f) => `${f.path}:${f.line} ${f.name}`).join(' | ')}`,
  );
});
