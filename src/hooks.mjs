// Where a repository's git hooks actually live, and whether they are wired the fast way.
//
// This exists because the obvious guess is wrong. In this fleet the hooks are in `.husky/_`, a
// `core.hooksPath` at `.githooks` or `tool/hooks/bin`, a `.git/hooks/pre-commit` that is NOT in version
// control at all, and in one case the hook is a one-line `node scripts/pre-commit.mjs` whose real logic
// is a delegate file. A scanner that only reads `.husky/pre-commit` therefore reports "not scoped to
// staged files" on repositories that scope perfectly well — a warning gate that lies is worse than no
// gate, so the resolution is done properly here and shared by `codwen check` and `codwen perf`.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

/** Hook names git calls; `.d` directories are also scanned. */
const HOOK_NAMES = ['pre-commit', 'pre-push', 'commit-msg', 'prepare-commit-msg', 'pre-rebase', 'post-commit', 'post-merge'];

/**
 * Directories that hold hooks, whether or not `core.hooksPath` points at them.
 *
 * `.husky/_` is deliberately NOT here: husky v9 sets `core.hooksPath=.husky/_` and fills that
 * directory with generated shims (`h`, `applypatch-msg`, `commit-msg`, …). Reading them inflated the
 * surface count to 22 on HIDE and can flip a verdict on text husky wrote. The user's real hooks live in
 * `.husky/`, which is scanned; a configured path that resolves to the shim dir is ignored below.
 */
const HOOK_DIRS = ['.husky', '.githooks', 'tool/hooks', 'tool/hooks/bin', '.git/hooks'];

/** A directory whose contents are generated shims, never a project's own hook logic. */
const SHIM_DIRS = new Set(['.husky/_', '.husky/_/']);

/** Standalone hook managers / configs, and the config files that scope them. */
const HOOK_CONFIGS = ['lefthook.yml', 'lefthook.yaml', '.pre-commit-config.yaml', '.lintstagedrc', '.lintstagedrc.json', '.lintstagedrc.mjs', '.lintstagedrc.cjs'];

/**
 * A hook is "scoped to staged files" when it filters to the commit's files rather than the whole tree.
 * `git diff --cached` (and its `--name-only --diff-filter=ACMR` form) is the shell idiom; lint-staged,
 * `{staged_files}`, `glob:`/`stage_fixed:` and `--staged` are the manager idioms. All are recognised.
 */
export const STAGED_RE = /(lint-staged|\{staged_files\}|staged_files|-staged\b|glob:|stage_fixed|diff\s+--cached|--cached|diff-filter)/i;
/** The parallel idioms: a manager flag or a runner that fans out. */
export const PARALLEL_RE = /(parallel:\s*true|concurrently|npm-run-all[^\n]*--parallel|pnpm\s+(?:-r\s+)?--parallel|turbo\s+run|turbo-run|nx\s+run-many)/i;
/**
 * A hook that delegates: any path-ish token ending in a script extension. Deliberately broad — the
 * forms seen in this fleet are `node scripts/x.mjs`, `pwsh -File "scripts/hooks/x.ps1"` (a quote
 * before the path), and `pwsh -File "$(git rev-parse --show-toplevel)/tool/hooks/x.ps1"` (a command
 * substitution). A regex that anchors on the interpreter's whitespace misses the last two, so every
 * candidate is extracted and then kept only if it resolves to a real file under the root.
 */
const CANDIDATE_PATH_RE = /[\w./-]+\.(?:mjs|cjs|js|ts|ps1|sh|py)/g;

/** Verbs that mean a hook actually does file work; a hook that only locks/meta is not "unscoped". */
export const WORK_RE = /(lint|eslint|prettier|format|stylelint|tsc\b|typecheck|test|vitest|jest|knip|ruff|clippy|gofmt|cargo\s+(?:fmt|clippy)|black\b|isort|gitleaks|secret)/i;

function readIf(file) {
  try {
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/**
 * The git admin dir for a work tree: `.git` may be a directory, a FILE holding `gitdir: <path>`, and
 * that path may in turn hold a `commondir` (the layout a linked worktree uses).
 * @param {string} root
 */
export function gitDirOf(root) {
  const dotGit = join(root, '.git');
  try {
    if (existsSync(dotGit) && statSync(dotGit).isDirectory()) return dotGit;
    const pointer = readIf(dotGit);
    if (!pointer) return null;
    const m = /gitdir:\s*(.+)/.exec(pointer);
    if (!m) return null;
    let dir = resolve(root, m[1].trim());
    const common = readIf(join(dir, 'commondir'));
    if (common) dir = resolve(dir, common.trim());
    return dir;
  } catch {
    return null;
  }
}

/** Read `core.hooksPath` out of the git config, best-effort and without needing git on PATH. */
export function configuredHooksPath(root) {
  const dir = gitDirOf(root);
  if (!dir) return null;
  for (const name of ['config', 'config.worktree']) {
    const text = readIf(join(dir, name));
    if (!text) continue;
    const core = /\[core\]([\s\S]*?)(?=\n\[|$)/i.exec(text);
    if (!core) continue;
    const hp = /^\s*hooksPath\s*=\s*(.+)$/im.exec(core[1]);
    if (hp) return hp[1].trim();
  }
  return null;
}

/** Files inside a directory that look like hooks (the git names plus any `.d` directory). */
function hookFilesIn(root, rel) {
  const dir = join(root, rel);
  const out = [];
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return out;
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        for (const inner of readdirSync(full)) out.push(join(rel, name, inner).replace(/\\/g, '/'));
      } else if (HOOK_NAMES.includes(name)) {
        out.push(join(rel, name).replace(/\\/g, '/'));
      }
    }
  } catch {
    /* a directory we cannot read is simply not evidence */
  }
  return out;
}

/**
 * Resolve every hook surface and read its text, following one level of delegation.
 * @param {string} root
 * @returns {{ files: Array<{path: string, text: string, staged: boolean, parallel: boolean, via?: string}>,
 *             sources: string[], exists: boolean, staged: boolean, parallel: boolean, work: boolean }}
 */
export function hookSurfaces(root) {
  const dirs = new Set(HOOK_DIRS);
  const configured = configuredHooksPath(root);
  const configuredRel = configured ? configured.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '') : null;
  if (configuredRel && !SHIM_DIRS.has(configuredRel)) dirs.add(configuredRel);
  // A hook dir inside a working tree is either a directory or a file; both are handled by hookFilesIn
  // (a file named `pre-commit` inside `.githooks` is the common case; `lefthook` puts a shell shim in
  // `.husky/_/<name>`).

  const files = [];
  const sources = [];
  for (const dir of dirs) for (const rel of hookFilesIn(root, dir)) sources.push(rel);
  for (const rel of HOOK_CONFIGS) {
    const text = readIf(join(root, rel));
    if (text !== null) {
      files.push({ path: rel, text, staged: STAGED_RE.test(text), parallel: PARALLEL_RE.test(text) });
      sources.push(rel);
    }
  }
  const pkg = readIf(join(root, 'package.json'));
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg);
      if (parsed['lint-staged']) {
        const text = JSON.stringify(parsed['lint-staged']);
        files.push({ path: 'package.json#lint-staged', text, staged: true, parallel: false });
        sources.push('package.json#lint-staged');
      }
    } catch {
      /* an unparseable package.json is not a hook surface */
    }
  }

  const seen = new Set(files.map((f) => f.path));
  for (const rel of sources) {
    if (seen.has(rel)) continue;
    const text = readIf(join(root, rel));
    if (text === null) continue;
    const entry = { path: rel, text, staged: STAGED_RE.test(text), parallel: PARALLEL_RE.test(text) };
    files.push(entry);
    seen.add(rel);
  }

  // Follow delegates, breadth-first and bounded: a hook is often a one-liner that hands off to a
  // script, and that script is where the staged scoping actually lives.
  const queue = [...files];
  let followed = 0;
  while (queue.length && followed < 20) {
    const from = queue.shift();
    CANDIDATE_PATH_RE.lastIndex = 0;
    let m;
    while ((m = CANDIDATE_PATH_RE.exec(from.text)) !== null) {
      const target = m[0]
        .replace(/\\/g, '/')
        .replace(/^(?:\.\/)+/, '')
        .replace(/^\/+/, '');
      if (seen.has(target)) continue;
      const extra = readIf(join(root, target));
      if (extra === null) continue;
      seen.add(target);
      followed++;
      const entry = { path: target, text: extra, staged: STAGED_RE.test(extra), parallel: PARALLEL_RE.test(extra), via: from.path };
      files.push(entry);
      queue.push(entry);
    }
  }

  return {
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    sources: [...new Set(sources)].sort(),
    exists: files.length > 0,
    staged: files.some((f) => f.staged),
    parallel: files.some((f) => f.parallel),
    work: files.some((f) => WORK_RE.test(f.text)),
  };
}

/**
 * `gh`-style best effort: reveal whether git thinks a hooks path is set, without failing when git is
 * absent. Kept separate from the file-based resolver so a caller can cross-check the two.
 * @param {string} root
 */
export function gitHooksPathFromGit(root) {
  try {
    const out = execFileSync('git', ['-C', root, 'config', '--get', 'core.hooksPath'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.trim() || null;
  } catch {
    return null;
  }
}
