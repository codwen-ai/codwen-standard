// The git-remote reader: the `issues` reporter needs an `owner/name` slug to open anything, and the
// previous implementation JSON-parsed a git config, so it always returned null. These cases pin the
// two shapes that actually occur here: a plain `.git` directory, and a worktree whose `.git` is a
// FILE pointing at a git dir with a `commondir` (the normal case for this fleet's leased slots).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readGitRemote } from '../src/manifest.mjs';

/** A throwaway directory with whatever git plumbing the case needs, removed afterwards. */
function withRepo(build, run) {
  const dir = mkdtempSync(join(tmpdir(), 'codwen-remote-'));
  try {
    build(dir);
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a plain .git/config yields owner/name', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.git'));
      writeFileSync(
        join(dir, '.git', 'config'),
        '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@github.com:dragoscv/vitals.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
        'utf8',
      );
    },
    (dir) => assert.equal(readGitRemote(dir), 'dragoscv/vitals'),
  );
});

test('a worktree .git FILE with a commondir yields owner/name', () => {
  withRepo(
    (dir) => {
      // <dir>/.git -> "gitdir: <dir>/real/worktrees/slot" and that git dir has a `commondir`.
      const real = join(dir, 'real');
      const worktreeGitDir = join(real, 'worktrees', 'slot');
      mkdirSync(worktreeGitDir, { recursive: true });
      writeFileSync(join(dir, '.git'), `gitdir: ${worktreeGitDir}\n`, 'utf8');
      writeFileSync(join(worktreeGitDir, 'commondir'), '../..\n', 'utf8');
      writeFileSync(join(real, 'config'), '[remote "origin"]\n\turl = https://github.com/dragoscv/horae-hub.git\n', 'utf8');
    },
    (dir) => assert.equal(readGitRemote(dir), 'dragoscv/horae-hub'),
  );
});

test('a directory with no git at all yields null, never a throw', () => {
  withRepo(
    () => {},
    (dir) => assert.equal(readGitRemote(dir), null),
  );
});

test('a non-github remote is returned as-is, never dropped', () => {
  withRepo(
    (dir) => {
      mkdirSync(join(dir, '.git'));
      writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://git.example.com/team/project.git\n', 'utf8');
    },
    (dir) => assert.equal(readGitRemote(dir), 'https://git.example.com/team/project.git'),
  );
});
