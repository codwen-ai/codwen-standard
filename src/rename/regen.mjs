// Regen — run the build/sync commands a manifest declares for GENERATED artifacts. A generated file
// must never be hand-edited (the next regen — often a sibling agent's — silently reverts it, and a
// byte-hash gate fails on the hand edit). The manifest names the command; this runs it.
import { spawnSync } from 'node:child_process';

/**
 * @param {string} root
 * @param {object} manifest
 * @param {{only?:string, dryRun?:boolean}} [opts]
 * @returns {{ran:Array<{glob:string, command:string, code:number, tail:string}>, skipped:Array}}
 */
export function regen(root, manifest, { only, dryRun = false } = {}) {
  const ran = [];
  const skipped = [];
  for (const g of manifest.generated ?? []) {
    if (only && !(g.glob.startsWith(only) || (g.why ?? '').includes(only))) {
      skipped.push(g);
      continue;
    }
    if (dryRun) {
      ran.push({ glob: g.glob, command: g.command, code: 0, tail: '(dry run)' });
      continue;
    }
    const res = spawnSync(g.command, { shell: true, cwd: root, encoding: 'utf8', timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
    const tail = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-4).join('\n');
    ran.push({ glob: g.glob, command: g.command, code: res.status ?? (res.error ? 1 : 0), tail });
  }
  return { ran, skipped };
}
