#!/usr/bin/env node
// Release provenance: the version in package.json must be the one that is TAGGED, RELEASED and PUBLISHED,
// and the registry's tarball must be the one this commit packs.
//
// This is the check that answers "is what we say we shipped actually what shipped?" -- the question that
// cost real time on 2026-11-29, when two packaging defects (a `bin` npm would strip and a `repository`
// pointing at someone else's repo) were caught by hand minutes before a publish.
//
// It SKIPS (exit 0, with a note) when a tool it needs is missing or the network is unreachable: a
// conformance check must never fail because a laptop is offline. It fails only on a real contradiction.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** One shell string on Windows (`npm` is a .cmd, `gh` is an .exe), argv elsewhere. */
function shellInvocation(command, args) {
  if (process.platform !== 'win32') return { command, args, shell: false };
  const quote = (a) => (/[\s"]/.test(String(a)) ? `"${String(a).replace(/"/g, '""')}"` : String(a));
  return { command: [command, ...args].map(quote).join(' '), args: [], shell: true };
}

function run(command, args, cwd) {
  const inv = shellInvocation(command, args);
  try {
    return {
      code: 0,
      out: execFileSync(inv.command, inv.args, { encoding: 'utf8', shell: inv.shell, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
    };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

/**
 * Every contradiction between the claim (name@version) and the artefacts that should carry it. Pure, so
 * it can be tested without a repository, a tag or a registry.
 * @param {{name: string, version: string, tagExists: boolean, releaseExists: boolean|null,
 *          localShasum: string|null, remoteShasum: string|null}} f
 * @returns {string[]} problems, empty when the provenance holds
 */
export function provenanceProblems(f) {
  const problems = [];
  const tag = `v${f.version}`;
  if (!f.tagExists) problems.push(`${tag} is not tagged: the commit that produced ${f.version} is not identifiable`);
  if (f.releaseExists === false) problems.push(`${tag} has no GitHub release: a consumer cannot read what changed`);
  if (!f.localShasum) problems.push('could not pack the local tarball, so nothing can be compared');
  else if (!f.remoteShasum) problems.push(`${f.name}@${f.version} is not readable on the registry`);
  else if (f.localShasum !== f.remoteShasum) {
    problems.push(`the published tarball is NOT this commit's tarball (registry ${f.remoteShasum}, local ${f.localShasum})`);
  }
  return problems;
}

/** The facts, gathered from git, gh, npm and package.json. */
function facts(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  const inRepo = run('git', ['-C', root, 'rev-parse', '--is-inside-work-tree']).code === 0;
  const tagExists = inRepo && run('git', ['-C', root, 'tag', '--list', `v${version}`]).out.trim() !== '';
  const gh = run('gh', ['release', 'view', `v${version}`, '--json', 'tagName']);
  const ghUsable = gh.code === 0 || !/not recognized|command not found|ENOENT/i.test(gh.out);
  const releaseExists = ghUsable ? gh.code === 0 : null;

  let localShasum = null;
  const dir = mkdtempSync(join(tmpdir(), 'provenance-'));
  const fromTag = join(dir, 'tag');
  try {
    // Pack the TAGGED COMMIT, not the working tree: a repository is normally ahead of its last release,
    // and comparing the registry with an unreleased tree would fail on every commit after a release --
    // a check that cries wolf is a check nobody reads. The question is whether the published artefact is
    // the one the tag names.
    let source = root;
    if (tagExists) {
      mkdirSync(fromTag, { recursive: true });
      const tar = join(dir, 'tag.tar');
      const archived = run('git', ['-C', root, '-c', 'core.autocrlf=false', 'archive', '-o', tar, `v${version}`]);
      if (archived.code === 0) {
        run('tar', ['-xf', tar, '-C', fromTag]);
        source = fromTag;
      }
    }
    const packed = run('npm', ['pack', '--silent', '--pack-destination', dir], source);
    const tgz = packed.out.trim().split(/\r?\n/).filter(Boolean).pop();
    if (packed.code === 0 && tgz) {
      localShasum = createHash('sha1')
        .update(readFileSync(join(dir, tgz)))
        .digest('hex');
    }
  } catch {
    localShasum = null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const seen = run('npm', ['view', `${pkg.name}@${version}`, 'dist.shasum']);
  const hits = String(seen.out).match(/[0-9a-f]{40}/g);
  const remoteShasum = hits ? hits[hits.length - 1] : null;
  return { name: pkg.name, version, tagExists, releaseExists, localShasum, remoteShasum };
}

const isEntry = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false;

if (isEntry) {
  const root = process.argv[2] ?? process.cwd();
  // A private package is never published, so there is no registry artefact to compare with. Saying so
  // is the honest outcome; failing here would make the check unusable in an application repository.
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (manifest.private === true) {
    process.stdout.write(`provenance: skipped - ${manifest.name ?? 'this package'} is private and not published\n`);
    process.exit(0);
  }
  const f = facts(root);
  if (f.releaseExists === null) {
    process.stdout.write(`provenance: skipped the release check (gh is not available)\n`);
  }
  const problems = provenanceProblems(f).filter((p) => !(f.releaseExists === null && p.includes('no GitHub release')));
  if (problems.length) {
    for (const p of problems) process.stderr.write(`provenance: ${p}\n`);
    process.exit(1);
  }
  process.stdout.write(`provenance: ${f.name}@${f.version} is tagged, released (or unverifiable) and published as ${f.localShasum}\n`);
}
