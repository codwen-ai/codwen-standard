#!/usr/bin/env node
// Pre-commit guard: refuse a NEW display occurrence of a retired term, using the SAME gate CI runs so
// the hook and the pipeline can never disagree. Drop this into a repo's `.husky/pre-commit` (or any
// git hook) as:  node templates/hooks/rename-guard.mjs  (or copy it into scripts/hooks/).
//
// It is cheap when it should be: if no staged path can be display copy for any manifest, it exits
// immediately without scanning the tree. Honours HUSKY=0.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.HUSKY === '0') process.exit(0);

const here = dirname(fileURLToPath(import.meta.url));
const root = process.argv.includes('--root')
  ? resolve(process.argv[process.argv.indexOf('--root') + 1])
  : resolve(here, '..', '..');

const renameDir = join(root, '.rename');
if (!existsSync(renameDir)) process.exit(0);
const manifests = readdirSync(renameDir).filter((n) => n.endsWith('.json') && !n.endsWith('.baseline.json'));
if (manifests.length === 0) process.exit(0);

// Staged, still-present files. If none can be display copy, there is nothing to gate.
let staged = [];
try {
  staged = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: root, encoding: 'utf8', windowsHide: true })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
} catch {
  process.exit(0);
}
const CAN_BE_DISPLAY = /\.(ts|tsx|js|jsx|mjs|cjs|json|md|mdx|markdown|txt|html|xml|yml|yaml|tf|rs|kt|swift|strings|xcstrings)$/i;
if (!staged.some((p) => CAN_BE_DISPLAY.test(p))) process.exit(0);

// Defer to the gate (one per manifest). The gate is the single definition of an offender.
const cli = resolve(here, '..', '..', 'bin', 'codwen.mjs');
for (const m of manifests) {
  const args = existsSync(cli)
    ? [cli, 'rename', 'gate', '--root', root, '--manifest', join(renameDir, m)]
    : ['codwen', 'rename', 'gate', '--root', root, '--manifest', join(renameDir, m)];
  const res = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) {
    process.stderr.write(res.stdout ?? '');
    process.stderr.write(res.stderr ?? '');
    process.stderr.write(
      `\npre-commit: a NEW display occurrence of a retired term reached a display surface (above).\n` +
        `  Fix the string, or — only for a genuine record — add the path to skipPaths in .rename/${m}.\n` +
        `  Bypass (NOT recommended): git commit --no-verify\n`,
    );
    process.exit(1);
  }
}
process.exit(0);
