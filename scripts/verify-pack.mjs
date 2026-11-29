#!/usr/bin/env node
// Packs the package and proves the tarball carries a working executable.
//
// Why this exists: npm 12 SILENTLY drops a `bin` entry whose value starts with "./" -- it prints a
// warning, publishes anyway, and every consumer gets a package with no CLI (2026-11-29: caught by
// hand moments before the first publish). A `dist.shasum` proves the tarball is the one you packed;
// it says nothing about what is INSIDE it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Run a command line through the shell. Node refuses to spawn a `.cmd` shim directly (`spawnSync
 * npm.cmd EINVAL`, the CVE-2024-27980 mitigation), and `npm` is a `.cmd` on Windows. The only
 * interpolated value is a temp directory this script just created, so there is nothing to inject.
 * `tar` is a real executable on both platforms and stays an argv call.
 */
function runShell(command) {
  return execFileSync(command, { shell: true, encoding: 'utf8' });
}

/**
 * Every problem with a packed manifest and the tarball's own file list. Pure, so a test can pin it.
 * @param {{name?: string, version?: string, bin?: Record<string, string>}} manifest  package.json inside the tarball
 * @param {string[]} files     the tarball's entry list, as `tar -tf` prints it (`package/...`)
 * @param {string[]} expected  binaries the package must offer
 * @returns {string[]} the problems, empty when the pack is good
 */
export function packedBinProblems(manifest, files, expected = ['codwen']) {
  const problems = [];
  const bin = manifest?.bin;
  if (!bin || typeof bin !== 'object' || Array.isArray(bin) || Object.keys(bin).length === 0) {
    return ['the packed manifest has no "bin" entry at all - the package would install no command'];
  }
  for (const name of expected) {
    if (!(name in bin)) problems.push(`the packed manifest does not offer the "${name}" command`);
  }
  for (const [name, target] of Object.entries(bin)) {
    if (typeof target !== 'string' || !target) {
      problems.push(`bin[${name}] has no target`);
      continue;
    }
    // The exact npm 12 behaviour: the "./" form is rejected and the entry silently removed.
    if (target.startsWith('./')) {
      problems.push(`bin[${name}] target ${target} keeps a "./" prefix, which npm strips`);
    }
    const packed = `package/${target.replace(/^\.\//, '')}`;
    if (!files.includes(packed)) {
      problems.push(`bin[${name}] target ${target} is not in the tarball (${packed} missing)`);
    }
  }
  return problems;
}

/** Pack once into a temp dir and read the manifest + file list back out of the tarball itself. */
function inspectPack() {
  const dir = mkdtempSync(join(tmpdir(), 'codwen-pack-'));
  try {
    const out = runShell(`npm pack --silent --pack-destination "${dir}"`);
    const name = out.trim().split(/\r?\n/).filter(Boolean).pop();
    const tgz = join(dir, name);
    const manifest = JSON.parse(execFileSync('tar', ['-xOf', tgz, 'package/package.json'], { encoding: 'utf8' }));
    const files = execFileSync('tar', ['-tf', tgz], { encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean);
    return { manifest, files };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const isEntry = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false;

if (isEntry) {
  const { manifest, files } = inspectPack();
  const problems = packedBinProblems(manifest, files);
  if (problems.length) {
    for (const p of problems) process.stderr.write(`verify-pack: ${p}\n`);
    process.stderr.write(`verify-pack: FAILED (${problems.length} problem(s)) - this tarball would install without a working CLI\n`);
    process.exit(1);
  }
  const names = Object.keys(manifest.bin).join(', ');
  process.stdout.write(`verify-pack: OK - ${manifest.name}@${manifest.version} carries ${names} (${files.length} files)\n`);
}
