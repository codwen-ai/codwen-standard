// Reading the two per-project documents:
//   codwen.project.json   — the health/runtime contract (projects-health SSOT, already used in
//                           production by apps/jobs and the hub registry). We only READ it.
//   codwen.standard.json  — the standard document this package introduces (optional).
//
// The rule: with no standard document, the runner still works — it derives a profile from the
// project kind and reports everything as WARN. Adoption is therefore opt-in and gradual.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';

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

/** Read the git remote of a repo root, best-effort, without spawning git. */
export function readGitRemote(root) {
  const cfg = readJsonIf(join(root, '.git', 'config'));
  if (!cfg || cfg.__error) return null;
  const section = cfg[`remote "origin"`];
  let url = section?.url ?? null;
  if (!url) return null;
  const m = /github\.com[:/]([^/]+)\/([^/.]+)/.exec(url);
  return m ? `${m[1]}/${m[2]}` : url;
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
