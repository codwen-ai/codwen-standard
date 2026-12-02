// The release driver: turn a committed, pushed HEAD into the four artefacts a release is -- the npm
// tarball, the tag, the GitHub release and the CHANGELOG section -- from ONE export of the commit.
//
// Two things it refuses to do, both learned the hard way on 2026-11-29:
//   - pack the WORKING TREE. `npm publish` packs what is on disk, so uncommitted work (a sibling's, in
//     a shared clone) rides into the tarball; the export is the only content guaranteed to match the
//     tag, so every gate runs against it and the publish happens inside it.
//   - publish a version whose `bin` npm would strip. `npm pack --dry-run` warns about NOTHING; the
//     entry is only removed at publish time, which is how a package with no CLI nearly shipped.
//
// The order is publish -> verify -> tag -> release, deliberately: the tag and the release are the claim
// "this version exists", and creating them before reading the registry back let a killed `npm` tag a
// version that was never uploaded (measured 2026-11-29: v1.5.0 tagged and released, registry answered
// 404). Every later step is idempotent, so re-running finishes the job.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

/** Patterns that must never reach a public tarball. Deliberately few and specific: a false positive
 *  blocks a release, so this is a backstop, not a linter. */
const SECRET_PATTERNS = [
  [/\b(sk-[A-Za-z0-9]{20,})\b/, 'an OpenAI-style key'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/, 'a GitHub token'],
  [/\b(AKIA[0-9A-Z]{16})\b/, 'an AWS access key id'],
  [/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/, 'a Slack token'],
  [/-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, 'a private key block'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm automation token'],
];

/** Files whose PRESENCE in a published tarball is itself the problem. Never a `.env.example`: that is
 *  the documented way to show which variables exist, and the house rule is that it carries names only. */
const NOT_A_FILE_TO_PUBLISH = /(^|\/)(\.npmrc|\.netrc|id_rsa|id_ed25519)$/i;
const ENV_FILE = /(^|\/)\.env(\.[^.]+)*$/i;
const ENV_TEMPLATE = /\.(example|sample|template)$/i;

/** @param {string} p @returns {boolean} */
function isForbiddenFile(p) {
  return NOT_A_FILE_TO_PUBLISH.test(p) || (ENV_FILE.test(p) && !ENV_TEMPLATE.test(p));
}

/** Text a secret could hide in. A tarball is scanned with a cap, so a large repo cannot stall a release. */
const SCANNABLE = /\.(mjs|cjs|js|jsx|ts|tsx|json|jsonc|yml|yaml|md|txt|sh|ps1|psm1|py|toml|ini|cfg|conf|properties|xml|html|css)$/i;
const MAX_SCAN_BYTES = 512 * 1024;

/**
 * A test file or a fixture is excluded from the CONTENT scan: its "key" is fake by definition, and a
 * gate that blocks a release on its own fixtures is a gate the first user disables (measured the hard
 * way: this package's own secret-scan test stopped its 1.4.0 release with two findings). A credentials
 * FILE is still refused everywhere -- that rule is about presence, not content.
 */
const TEST_PATH = /(^|\/)(test|tests|__tests__|__mocks__|fixtures?|e2e)\/|\.(test|spec)\./i;

/** A synchronous pause. Node allows `Atomics.wait` on the main thread, unlike a browser. */
function sleepMs(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * The exit code of a `spawnSync` result, with "unknown" treated as failure.
 *
 * `status` is null when the child was killed by a signal (a cleaned-up terminal kills the publish, for
 * instance) and `error` is set when it never started. `status ?? 0` therefore reported KILLED as
 * SUCCESS: the driver went on to create the tag and the GitHub release for a version that had never
 * been uploaded (measured 2026-11-29 on v1.5.0, registry 404 while the tag existed). Pure, so a test
 * pins it.
 * @param {{status?: number|null, signal?: string|null, error?: unknown}} res
 * @returns {number}
 */
export function exitCodeOf(res) {
  const status = res?.status;
  if (status === null || status === undefined) return 1;
  return status;
}

/**
 * The secrets visible in the content that is about to be published. Pure: the caller reads the files,
 * so a test feeds it fixtures.
 * @param {Array<{path: string, text?: string}>} entries  every file in the pack
 * @returns {string[]} problems, empty when the pack is clean
 */
export function secretProblems(entries) {
  const problems = [];
  for (const entry of entries) {
    const p = String(entry?.path ?? '');
    if (isForbiddenFile(p)) {
      problems.push(`${p}: a credentials file must never be published`);
      continue;
    }
    const text = entry?.text;
    if (typeof text !== 'string') continue;
    for (const [re, what] of SECRET_PATTERNS) {
      const m = re.exec(text);
      if (m) problems.push(`${p}: looks like ${what} (${m[0].slice(0, 8)}…)`);
    }
  }
  return problems;
}

/** The file list that will actually be scanned: only files a secret could hide in, under the cap. */
export function scannableFiles(files, sizeOf) {
  return files.filter((f) => {
    // A credentials file is judged by its NAME, everywhere and whatever its extension -- this must come
    // first: filtering it here meant `secretProblems` never saw it, so the presence rule was dead code.
    if (isForbiddenFile(f)) return true;
    if (TEST_PATH.test(f)) return false;
    return SCANNABLE.test(f) && (sizeOf?.(f) ?? 0) <= MAX_SCAN_BYTES;
  });
}

/**
 * The problems that must block a release, from facts the caller gathers. Pure, so the release rules
 * are pinned by tests rather than by remembering them.
 * @param {object} f
 * @param {boolean} f.dirty                 the working tree has uncommitted changes
 * @param {string|null} f.head              the commit that will be tagged
 * @param {string|null} f.upstream          the remote ref for that commit's branch
 * @param {string|null} f.publishedVersion  the version already on the registry, if any
 * @param {string} f.version                the version about to be released
 * @param {number} f.testExit               0 when the suite passed in the export
 * @param {number} f.validateExit           0 when the catalog validated in the export
 * @param {string[]} f.packProblems         from scripts/verify-pack.mjs
 * @param {string[]} f.secretProblems       from secretProblems()
 * @returns {string[]}
 */
export function preflightProblems(f) {
  const problems = [];
  if (!f.head) problems.push('no HEAD');
  if (f.head && !f.upstream) {
    problems.push('the current branch has no upstream ref, so a tag would name a commit others cannot fetch');
  }
  if (f.head && f.upstream && f.head !== f.upstream) {
    problems.push(
      `HEAD ${f.head.slice(0, 8)} is not pushed (origin is ${f.upstream.slice(0, 8)}): commit and push first`,
    );
  }
  if (f.publishedVersion === f.version) {
    problems.push(`${f.version} is already published - a version is immutable, bump it`);
  }
  if (f.testExit !== 0) problems.push(`the test suite failed in the export (exit ${f.testExit})`);
  if (f.validateExit !== 0) problems.push(`the catalog did not validate in the export (exit ${f.validateExit})`);
  for (const p of f.packProblems ?? []) problems.push(`pack: ${p}`);
  for (const p of f.secretProblems ?? []) problems.push(`secret: ${p}`);
  // `dirty` is REPORTED, never fatal: the release uses the export, so uncommitted work cannot leak into
  // it. Saying so out loud is the difference between a warning and a surprise.
  return problems;
}

/** The CHANGELOG section for a version: from `## <version>` to the next `## `. */
export function changelogSection(text, version) {
  const s = String(text ?? '');
  const start = s.indexOf(`## ${version}`);
  if (start < 0) return null;
  const next = s.indexOf('\n## ', start + 1);
  return (next > 0 ? s.slice(start, next) : s.slice(start)).trim();
}

/** Quote one argument when the whole command has to travel as a single shell string. */
function quoteArg(a) {
  const s = String(a);
  return /[\s"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * How to invoke a CLI on a given platform.
 *
 * On Windows `npm` is a `.cmd` and `gh` is an `.exe`, and Node refuses to spawn either by bare name
 * without a shell (`spawnSync npm.cmd EINVAL`; asking for `gh.cmd` gives "not recognized" -- measured
 * while releasing 1.4.0, where the tag was pushed but the GitHub release step died). So on Windows the
 * whole command travels through the shell as ONE string and cmd.exe resolves the real file via PATHEXT.
 * One string, never `(args, { shell: true })`: the latter is DEP0190, and its warning is right -- Node
 * concatenates args unescaped, so the quoting has to be ours.
 * @param {string} platform   `process.platform`
 * @param {string} command
 * @param {string[]} args
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
export function shellInvocation(platform, command, args) {
  if (platform !== 'win32') return { command, args, shell: false };
  return { command: [command, ...args].map(quoteArg).join(' '), args: [], shell: true };
}

/** Run a command. argv arrays on POSIX, one shell string on Windows (see `shellInvocation`). */
function defaultRun(command, args, opts = {}) {
  const inv = shellInvocation(process.platform, command, args);
  const res = spawnSync(inv.command, inv.args, {
    encoding: 'utf8',
    stdio: opts.stdio ?? 'pipe',
    windowsHide: true,
    shell: inv.shell,
    ...opts.spawn,
  });
  return {
    code: exitCodeOf(res),
    out: `${res.stdout ?? ''}${res.stderr ?? ''}`,
    error: res.error?.message ?? (res.signal ? `the command was killed by ${res.signal}` : undefined),
  };
}

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/**
 * The version npm reports for a spec, or null when nothing is published under it.
 *
 * npm writes its own log lines to stderr and the VALUE to stdout, and this driver merges the two into
 * one string, so "the last line" is an npm notice as often as it is the answer (measured: the
 * already-published guard silently passed because of it). `--json` plus a regex over the whole output
 * is order-independent.
 * @param {Function} run
 * @param {string} spec
 */
function npmVersion(run, spec) {
  const res = run('npm', ['view', spec, 'version', '--json']);
  const m = /"(\d+\.\d+\.\d+(?:[-+][^"]*)?)"/.exec(res.out ?? '');
  return m ? m[1] : null;
}

/** The registry's shasum for a spec, or null: same interleaving problem, same fix. */
function npmShasum(run, spec) {
  const res = run('npm', ['view', spec, 'dist.shasum']);
  const hits = String(res.out ?? '').match(/[0-9a-f]{40}/g);
  return hits ? hits[hits.length - 1] : null;
}

/**
 * The ordered steps of a release, as a pure decision so the mode is testable without publishing.
 *
 * `--via-ci` hands the publish to this repo's `Publish` workflow: pushing the tag is the trigger, so the
 * driver's own job ends at `tag`. It exists because the local publish needs an npm identity this machine
 * does not hold (measured 2026-12-01: `npm whoami` 401, `npm publish` E404 on a package no local user
 * owns) while CI can use a trusted publisher, and because the artefacts the driver would create locally
 * (the registry check, the GitHub release) must still be created by SOMETHING after the upload -- in this
 * mode the workflow owns them, never nobody.
 * @param {{ viaCi?: boolean }} [opts]
 * @returns {string[]}
 */
export function releaseSteps({ viaCi = false } = {}) {
  return viaCi ? ['preflight', 'tag', 'ci-publish'] : ['preflight', 'npm-publish', 'verify', 'tag', 'release'];
}

/**
 * Run the release. `--dry-run` (the default) performs the whole pre-flight and stops.
 * @param {object} opts
 * @param {string} opts.root
 * @param {boolean} [opts.dryRun]  default true
 * @param {string} [opts.access]   npm access, default `public`
 * @param {boolean} [opts.skipTests]
 * @param {string} [opts.repo]     `owner/name` for gh
 * @param {boolean} [opts.viaCi]   stop at the tag and let the `Publish` workflow publish it
 * @param {(m: string) => void} [opts.log]
 * @param {Function} [opts.run]    test seam
 * @returns {{ ok: boolean, steps: Array<{step: string, status: string, detail?: string}>, problems: string[] }}
 */
export function runPublish(opts = {}) {
  const root = opts.root ?? process.cwd();
  const dryRun = opts.dryRun !== false;
  const viaCi = opts.viaCi === true;
  const access = opts.access ?? 'public';
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const run = opts.run ?? defaultRun;
  const steps = [];

  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  const tag = `${opts.tagPrefix ?? 'v'}${version}`;
  log(`publishing ${pkg.name}@${version} (tag ${tag})${dryRun ? ' [dry-run]' : ''}`);
  log(`release steps: ${releaseSteps({ viaCi }).join(' -> ')}`);

  const head = git(root, ['rev-parse', 'HEAD']);
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const upstream = branch && branch !== 'HEAD' ? git(root, ['rev-parse', `origin/${branch}`]) : null;
  const dirty = (git(root, ['status', '--porcelain']) ?? '') !== '';
  steps.push({ step: 'commit', status: 'ok', detail: `${(head ?? '?').slice(0, 8)} dirty=${dirty}` });

  const published = npmVersion(run, `${pkg.name}@${version}`) === version ? version : null;

  const problems = [];
  let exportDir = mkdtempSync(join(tmpdir(), 'codwen-publish-'));
  try {
    // Archive to a FILE: a tar stream cannot travel through a utf8 pipe without being corrupted.
    // `core.autocrlf=false` because the system gitconfig is `true` and git archive re-applies it.
    const archive = join(exportDir, 'src.tar');
    const arch = run('git', ['-c', 'core.autocrlf=false', 'archive', '-o', archive, head ?? 'HEAD'], { spawn: { cwd: root } });
    if (arch.code !== 0) problems.push(`git archive failed: ${arch.out.trim()}`);
    const untar = run('tar', ['-xf', archive, '-C', exportDir]);
    if (untar.code !== 0) problems.push(`tar extract failed: ${untar.out.trim()}`);
    rmSync(archive, { force: true });
    steps.push({ step: 'export', status: problems.length ? 'failed' : 'ok', detail: exportDir });

    const testExit = opts.skipTests ? 0 : run(process.execPath, ['--test'], { spawn: { cwd: exportDir } }).code;
    steps.push({ step: 'tests', status: testExit === 0 ? 'ok' : 'failed', detail: `exit ${testExit}` });

    const validateExit = run(process.execPath, ['bin/codwen.mjs', 'validate'], { spawn: { cwd: exportDir } }).code;
    steps.push({ step: 'validate', status: validateExit === 0 ? 'ok' : 'failed', detail: `exit ${validateExit}` });

    const packRes = run(process.execPath, ['scripts/verify-pack.mjs'], { spawn: { cwd: exportDir } });
    const packProblems =
      packRes.code === 0
        ? []
        : [packRes.out
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.startsWith('verify-pack:') && !l.includes('FAILED'))
            .map((l) => l.replace(/^verify-pack:\s*/, ''))
            .join('; ') || 'verify-pack failed'];
    steps.push({ step: 'pack', status: packRes.code === 0 ? 'ok' : 'failed', detail: packRes.code === 0 ? 'bin survives' : 'bin would be stripped' });

    // Secrets: scan what npm would pack, read from the export. The export is NOT a git repository, so
    // the file list has to come from the filesystem (`git ls-files` there prints "fatal: not a git
    // repository" -- which split into one line and silently produced "0/1 file(s) scanned").
    const listed = readdirSync(exportDir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => `${e.parentPath ?? e.path}${sep}${e.name}`)
      .map((abs) => abs.slice(exportDir.length + 1).split(sep).join('/'))
      .filter((rel) => !rel.startsWith('.git'));
    const sizeOf = (rel) => {
      try {
        return statSync(join(exportDir, rel.split('/').join(sep))).size;
      } catch {
        return 0;
      }
    };
    const scanned = scannableFiles(listed, sizeOf);
    const entries = scanned.map((rel) => {
      try {
        return { path: rel, text: readFileSync(join(exportDir, rel.split('/').join(sep)), 'utf8') };
      } catch {
        return { path: rel };
      }
    });
    const secrets = secretProblems(entries);
    steps.push({ step: 'secrets', status: secrets.length ? 'failed' : 'ok', detail: `${entries.length}/${listed.length} file(s) scanned` });

    problems.push(
      ...preflightProblems({ dirty, head, upstream, publishedVersion: published, version, testExit, validateExit, packProblems, secretProblems: secrets }),
    );

    if (problems.length || dryRun) {
      steps.push({ step: 'preflight', status: problems.length ? 'failed' : 'ok', detail: problems.length ? `${problems.length} problem(s)` : 'clean' });
      for (const p of problems) log(`  ! ${p}`);
      if (dirty) log('note: the working tree has uncommitted changes; they are NOT part of this release');
      if (dryRun) log(problems.length ? 'dry-run: the release would be blocked' : 'dry-run: the release would go ahead');
      return { ok: problems.length === 0, steps, problems };
    }

    /** Tag and push, idempotently: a tag that already exists is the normal state of a re-run. */
    const createTag = () => {
      if (!git(root, ['tag', '--list', tag])) {
        git(root, ['tag', '-a', tag, '-m', `${pkg.name} ${version}`]);
        git(root, ['push', 'origin', tag]);
        steps.push({ step: 'tag', status: 'ok', detail: `${tag} created and pushed` });
      } else {
        steps.push({ step: 'tag', status: 'ok', detail: `${tag} already existed` });
      }
    };

    // --- --via-ci: the tag IS the deliverable. The push starts the `Publish` workflow, which owns the npm
    // publish, the registry check and the GitHub release. This machine has no npm identity for the package
    // (measured 2026-12-01: `npm whoami` 401, `npm publish` E404), and a second publisher would race the
    // workflow's own `--access` and its OIDC identity, so the local run deliberately stops here.
    if (viaCi) {
      createTag();
      steps.push({ step: 'ci-publish', status: 'ok', detail: 'the Publish workflow publishes, verifies the registry and creates the release' });
      log('the tag push starts the Publish workflow; watch it with `gh run watch` before calling the release done');
      return { ok: true, steps, problems: [] };
    }

    // --- publish to npm, from the export, interactively (the owner may have to approve in a browser)
    log(`publishing to npm (access ${access}); a browser approval, if asked for, is yours to give`);
    const pub = run('npm', ['publish', '--access', access], { stdio: 'inherit', spawn: { cwd: exportDir } });
    steps.push({ step: 'npm-publish', status: pub.code === 0 ? 'ok' : 'failed', detail: `exit ${pub.code}` });
    if (pub.code !== 0) {
      log('npm publish failed; no tag and no release were created, so re-running finishes the job');
      return { ok: false, steps, problems: [`npm publish exited ${pub.code}`] };
    }

    // --- VERIFY FIRST, then tag. The tag and the release are the claim "this version exists"; creating
    // them before checking the registry let a false success (a killed npm, see defaultRun) publish a tag
    // for a version that was never uploaded (measured 2026-11-29: v1.5.0 tagged + released, registry
    // 404). Order: publish -> verify -> tag -> release.
    const local = run('npm', ['pack', '--silent'], { spawn: { cwd: exportDir } });
    const tgz = (local.out ?? '').trim().split(/\r?\n/).filter(Boolean).pop();
    const localShasum = tgz
      ? execFileSync(
          process.execPath,
          [
            '-e',
            "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha1').update(f.readFileSync(process.argv[1])).digest('hex'))",
            join(exportDir, tgz),
          ],
          { encoding: 'utf8' },
        ).trim()
      : null;
    let remoteShasum = null;
    // The registry's read path lags a fresh publish by minutes; poll, bounded.
    for (let i = 0; i < 36 && !remoteShasum; i++) {
      remoteShasum = npmShasum(run, `${pkg.name}@${version}`);
      if (!remoteShasum) sleepMs(10_000);
    }
    const same = Boolean(remoteShasum && localShasum && remoteShasum === localShasum);
    steps.push({ step: 'verify', status: same ? 'ok' : 'failed', detail: `remote ${remoteShasum ?? '?'} vs local ${localShasum ?? '?'}` });
    if (!same) {
      log('the registry does not show this version yet, so NO tag and NO release were created');
      return {
        ok: false,
        steps,
        problems: [
          remoteShasum
            ? `the published shasum (${remoteShasum}) is not the tarball that was gated (${localShasum})`
            : `${pkg.name}@${version} is not readable on the registry after the publish; it may still be processing - re-run to tag it`,
        ],
      };
    }

    // --- tag + release, both idempotent
    createTag();

    const section = changelogSection(readFileSync(join(exportDir, 'CHANGELOG.md'), 'utf8'), version);
    if (section) {
      const notesFile = join(exportDir, '.release-notes.md');
      writeFileSync(notesFile, `${section}\n`, 'utf8');
      const repoArgs = opts.repo ? ['--repo', opts.repo] : [];
      const has = run('gh', ['release', 'view', tag, ...repoArgs]);
      if (has.code === 0) {
        steps.push({ step: 'release', status: 'ok', detail: 'already existed' });
      } else {
        const created = run('gh', ['release', 'create', tag, '--title', `${pkg.name} ${tag}`, '--notes-file', notesFile, ...repoArgs]);
        steps.push({ step: 'release', status: created.code === 0 ? 'ok' : 'failed', detail: created.code === 0 ? 'created' : created.out.trim().split(/\r?\n/).slice(0, 2).join(' ') });
      }
    } else {
      steps.push({ step: 'release', status: 'skipped', detail: `no "## ${version}" section in CHANGELOG.md` });
    }

    return { ok: true, steps, problems: [] };
  } finally {
    rmSync(exportDir, { recursive: true, force: true });
    exportDir = null;
  }
}
