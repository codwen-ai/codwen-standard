// The hook resolver. Each case here was a real false failure of the naive `.husky/pre-commit` scan:
// a `core.hooksPath` at `.githooks`, the shell `git diff --cached` idiom, and a hook that is a
// one-line delegate to a script. A warning gate that reports these as "not scoped to staged files" is
// worse than no gate, so the resolver is pinned case by case.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hookSurfaces, configuredHooksPath, gitDirOf } from '../src/hooks.mjs';

function withRepo(build, run) {
  const dir = mkdtempSync(join(tmpdir(), 'codwen-hooks-'));
  try {
    build(dir);
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('husky + lint-staged is staged', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.husky'), { recursive: true });
      writeFileSync(join(dir, '.husky', 'pre-commit'), 'npx lint-staged\n', 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.exists, true);
      assert.equal(s.staged, true);
      assert.equal(s.parallel, false);
    },
  );
});

test('core.hooksPath at .githooks wins, and the shell diff idiom counts as staged', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.git'), { recursive: true });
      writeFileSync(join(dir, '.git', 'config'), '[core]\n\thooksPath = .githooks\n', 'utf8');
      mkdirSync(join(dir, '.githooks'), { recursive: true });
      writeFileSync(
        join(dir, '.githooks', 'pre-commit'),
        '#!/bin/sh\nfiles=$(git diff --cached --name-only --diff-filter=ACMR)\n[ -z "$files" ] && exit 0\n',
        'utf8',
      );
    },
    (dir) => {
      assert.equal(configuredHooksPath(dir), '.githooks');
      const s = hookSurfaces(dir);
      assert.equal(s.staged, true, 'the git diff --cached idiom must be recognised');
      assert.ok(s.files.some((f) => f.path === '.githooks/pre-commit'));
    },
  );
});

test('a one-line delegate hook is followed to its script', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.husky'), { recursive: true });
      writeFileSync(join(dir, '.husky', 'pre-commit'), 'node scripts/pre-commit.mjs\n', 'utf8');
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'pre-commit.mjs'), "const files = sh('git diff --cached --name-only');\n", 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.staged, true, 'the delegate script is where the scoping lives');
      const via = s.files.find((f) => f.path === 'scripts/pre-commit.mjs');
      assert.ok(via, 'the delegate file must appear in the surfaces');
      assert.equal(via.via, '.husky/pre-commit');
    },
  );
});

test('a repository with no hook surface reports exists:false, not a failure', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'src', 'index.ts'), 'export const a = 1;\n', 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.exists, false);
      assert.equal(s.staged, false);
    },
  );
});

test('a worktree whose .git is a FILE with a commondir still resolves core.hooksPath', () => {
  withRepo(
    (dir) => {
      const real = join(dir, 'real');
      const wtDir = join(real, 'worktrees', 'slot');
      mkdirSync(wtDir, { recursive: true });
      writeFileSync(join(dir, '.git'), `gitdir: ${wtDir}\n`, 'utf8');
      writeFileSync(join(wtDir, 'commondir'), '../..\n', 'utf8');
      writeFileSync(join(real, 'config'), '[core]\n\thooksPath = tool/hooks/bin\n', 'utf8');
      mkdirSync(join(dir, 'tool', 'hooks', 'bin'), { recursive: true });
      writeFileSync(join(dir, 'tool', 'hooks', 'bin', 'pre-commit'), 'npm run lint -- --staged\n', 'utf8');
    },
    (dir) => {
      assert.equal(gitDirOf(dir).replace(/\\/g, '/').endsWith('real'), true);
      assert.equal(configuredHooksPath(dir), 'tool/hooks/bin');
      const s = hookSurfaces(dir);
      assert.ok(s.sources.includes('tool/hooks/bin/pre-commit'), 'the configured dir must be scanned');
    },
  );
});

test('lefthook with parallel and staged_files is both staged and parallel', () => {
  withRepo(
    (dir) => writeFileSync(join(dir, 'lefthook.yml'), 'pre-commit:\n  parallel: true\n  commands:\n    fmt:\n      run: prettier {staged_files}\n', 'utf8'),
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.staged, true);
      assert.equal(s.parallel, true);
    },
  );
});

test('a delegate quoted with -File is followed (the vitals shape)', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
      writeFileSync(
        join(dir, '.git', 'hooks', 'pre-commit'),
        '#!/bin/sh\nexec pwsh -NoProfile -ExecutionPolicy Bypass -File "scripts/hooks/pre-commit.ps1" "$@"\n',
        'utf8',
      );
      mkdirSync(join(dir, 'scripts', 'hooks'), { recursive: true });
      // The real work, scoped to staged files — inside the delegate, not the hook.
      writeFileSync(join(dir, 'scripts', 'hooks', 'pre-commit.ps1'), '$staged = git diff --cached --name-only\nnpx prettier $staged\n', 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.staged, true, 'a quoted -File delegate must be followed');
      assert.ok(s.files.some((f) => f.path === 'scripts/hooks/pre-commit.ps1'));
    },
  );
});

test('a delegate behind $(git rev-parse --show-toplevel) is followed (the caelia shape)', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, 'tool', 'hooks', 'bin'), { recursive: true });
      writeFileSync(join(dir, 'tool', 'hooks', 'bin', 'pre-commit'), '#!/bin/sh\npwsh -File "$(git rev-parse --show-toplevel)/tool/hooks/pre-commit.ps1"\n', 'utf8');
      writeFileSync(join(dir, 'tool', 'hooks', 'pre-commit.ps1'), 'Invoke-Prettier -Staged\n', 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.ok(s.files.some((f) => f.path === 'tool/hooks/pre-commit.ps1'), 'the substitution path must be followed');
      assert.equal(s.staged, true, '-Staged in the delegate counts');
    },
  );
});

test('a hook that only takes a lock reports no work, so scoping is not applicable', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.githooks'), { recursive: true });
      writeFileSync(join(dir, '.githooks', 'pre-commit'), '#!/bin/sh\nnode scripts/commit-lock-acquire.mjs\n', 'utf8');
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      writeFileSync(join(dir, 'scripts', 'commit-lock-acquire.mjs'), 'acquireLock();\n', 'utf8');
    },
    (dir) => {
      const s = hookSurfaces(dir);
      assert.equal(s.exists, true);
      assert.equal(s.work, false, 'a lock-only hook does no file work');
      assert.equal(s.staged, false);
    },
  );
});
