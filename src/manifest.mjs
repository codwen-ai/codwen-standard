// Reading the two per-project documents:
//   codwen.project.json   — the health/runtime contract (projects-health SSOT, already used in
//                           production by apps/jobs and the hub registry). We only READ it.
//   codwen.standard.json  — the standard document this package introduces (optional).
//
// The rule: with no standard document, the runner still works — it derives a profile from the
// project kind and reports everything as WARN. Adoption is therefore opt-in and gradual.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

export const STANDARD_FILENAME = 'codwen.standard.json';
export const PROJECT_FILENAME = 'codwen.project.json';
export const PLATFORM_FILENAME = 'codwen.platform.json';

function readJsonIf(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { __error: String(err.message ?? err) };
  }
}

/** Walk up from `start` looking for `filename`. */
export function findUp(start, filename) {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, filename);
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Turn any git remote URL into an `owner/name` slug, falling back to the URL itself. */
function remoteSlug(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  const m = /github\.com[:/]([^/]+)\/([^/.]+)/.exec(raw);
  return m ? `${m[1]}/${m[2]}` : raw;
}

/**
 * Read `remote "origin"` out of an INI git config. Exists because a worktree (the normal case in
 * this fleet) has a `.git` FILE pointing at the real git dir, whose `config` may in turn live in a
 * common dir — a plain `<root>/.git/config` read covers neither.
 * @param {string} root
 */
function originUrlFromConfig(root) {
  let gitDir = join(root, '.git');
  try {
    if (existsSync(gitDir) && statSync(gitDir).isFile()) {
      const pointer = /gitdir:\s*(.+)/.exec(readFileSync(gitDir, 'utf8'));
      if (pointer) gitDir = resolve(root, pointer[1].trim());
      const common = join(gitDir, 'commondir');
      if (existsSync(common)) gitDir = resolve(gitDir, readFileSync(common, 'utf8').trim());
    }
  } catch {
    /* best effort: a broken pointer just means we fall through to no remote */
  }
  let config = join(gitDir, 'config');
  if (!existsSync(config)) config = join(root, '.git', 'config');
  if (!existsSync(config)) return null;
  try {
    const text = readFileSync(config, 'utf8');
    const section = /\[remote "origin"\]([\s\S]*?)(?=\n\[|$)/.exec(text);
    if (!section) return null;
    const url = /^\s*url\s*=\s*(.+)$/m.exec(section[1]);
    return url ? url[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Read the git remote of a repo root, best-effort. `git remote get-url` is authoritative (it also
 * resolves worktrees and `insteadOf` rewrites); the config scan is the fallback for when git is not
 * on PATH. The previous implementation JSON-parsed a git config, so it always returned null and the
 * `issues` reporter silently reported "0 to open" on every repo.
 */
export function readGitRemote(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const slug = remoteSlug(out);
    if (slug) return slug;
  } catch {
    /* git missing, or no origin: fall through to the config scan */
  }
  return remoteSlug(originUrlFromConfig(root));
}

/** Read the one-line repo slug from a directory name (fallback identity). */
export function readPathSlug(root) {
  return resolve(root).split(/[\\/]/).pop() ?? null;
}

/**
 * Build the project context the runner needs.
 * @param {{root?: string, profiles?: string[], surfaces?: string[]}} opts
 */
export function loadProject(opts = {}) {
  const root = resolve(opts.root ?? process.cwd());
  const standardPath = findUp(root, STANDARD_FILENAME);
  const projectPath = findUp(root, PROJECT_FILENAME);
  const platformPath = findUp(root, PLATFORM_FILENAME);
  const rawStandard = standardPath ? readJsonIf(standardPath) : null;
  const rawProject = projectPath ? readJsonIf(projectPath) : null;
  const rawPlatform = platformPath ? readJsonIf(platformPath) : null;
  const standard = rawStandard && !rawStandard.__error ? rawStandard : {};
  const project = rawProject && !rawProject.__error ? rawProject : {};

  const profiles = opts.profiles?.length
    ? opts.profiles
    : (standard.profiles ?? deriveProfiles(project.kind));
  const surfaces = opts.surfaces?.length
    ? opts.surfaces
    : (standard.surfaces ?? deriveSurfaces(project.kind));

  return {
    root,
    slug: project.slug ?? readPathSlug(root),
    name: project.name ?? null,
    kind: project.kind ?? null,
    profiles: [...new Set(['core', ...profiles])],
    surfaces,
    standard,
    standardPath,
    project,
    projectPath,
    platform: rawPlatform && !rawPlatform.__error ? rawPlatform : {},
    platformPath,
    gitRemote: project.repo ?? readGitRemote(root),
    errors: [
      ...(rawStandard?.__error ? [`${STANDARD_FILENAME}: ${rawStandard.__error}`] : []),
      ...(rawProject?.__error ? [`${PROJECT_FILENAME}: ${rawProject.__error}`] : []),
      ...(rawPlatform?.__error ? [`${PLATFORM_FILENAME}: ${rawPlatform.__error}`] : []),
    ],
  };
}

/**
 * Which surfaces a project kind implies when nothing is declared. Deliberately conservative: an
 * unknown kind gets `*`, so nothing is silently skipped — a wrong guess in favour of *reporting*
 * is the safe direction for an advisory tool.
 */
export function deriveSurfaces(kind) {
  switch (kind) {
    case 'site':
      return ['web'];
    case 'app':
      return ['web', 'desktop', 'android', 'ios'];
    case 'service':
      return ['service'];
    case 'library':
      return ['library'];
    case 'tool':
      return ['cli'];
    case 'research':
      return ['lab'];
    case 'product':
      return ['web', 'service'];
    case 'repo':
    case undefined:
    case null:
      return ['*'];
    default:
      return ['*'];
  }
}

/** The profiles a kind implies when the project declares none. */
export function deriveProfiles(kind) {
  switch (kind) {
    case 'product':
      return ['core', 'web', 'service'];
    case 'site':
      return ['core', 'web'];
    case 'app':
      return ['core', 'web', 'desktop', 'mobile'];
    case 'service':
      return ['core', 'service'];
    case 'library':
      return ['core', 'library'];
    case 'tool':
      return ['core', 'cli'];
    case 'research':
      return ['core', 'lab'];
    default:
      return ['core'];
  }
}
