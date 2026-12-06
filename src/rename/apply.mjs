// Apply — the ONE deterministic pass that rewrites DISPLAY copy from the manifest. It never touches
// ident, record or generated occurrences (that is the whole point), runs report-only by default, and
// is idempotent: after a successful apply a re-census shows zero display hits.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {string} root
 * @param {{occurrences:Array}} censusResult
 * @param {object} manifest
 * @param {{write?:boolean}} [opts]
 * @returns {{filesChanged:number, linesChanged:number, write:boolean, changes:Array}}
 */
export function applyRename(root, censusResult, manifest, { write = false } = {}) {
  const toOf = new Map();
  for (const r of manifest.rewrites) toOf.set(r.from.toLowerCase(), r.to);

  // Group display spans by file -> line -> [{start,end,to}], using 0-based offsets.
  const byPath = new Map();
  for (const o of censusResult.occurrences) {
    if (o.class !== 'display') continue;
    const to = toOf.get(o.text.toLowerCase());
    if (to === undefined) continue;
    const start = o.col - 1;
    const rec = { start, end: start + o.text.length, to };
    if (!byPath.has(o.path)) byPath.set(o.path, new Map());
    const byLine = byPath.get(o.path);
    if (!byLine.has(o.line)) byLine.set(o.line, []);
    byLine.get(o.line).push(rec);
  }

  let filesChanged = 0;
  let linesChanged = 0;
  const changes = [];
  for (const [path] of [...byPath].sort((a, b) => a[0].localeCompare(b[0]))) {
    const byLine = byPath.get(path);
    const text = readFileSync(join(root, path), 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    let touched = 0;
    for (const [lineNo, spans] of byLine) {
      const idx = lineNo - 1;
      if (idx < 0 || idx >= lines.length) continue;
      // Splice right-to-left so earlier offsets stay valid.
      const ordered = [...spans].sort((a, b) => b.start - a.start);
      let line = lines[idx];
      let lineTouched = false;
      for (const s of ordered) {
        const found = line.slice(s.start, s.end);
        if (!found) continue;
        const next = `${line.slice(0, s.start)}${s.to}${line.slice(s.end)}`;
        if (next !== line) {
          line = next;
          lineTouched = true;
        }
      }
      if (lineTouched) {
        const before = lines[idx];
        lines[idx] = line;
        touched++;
        changes.push({ path, line: lineNo, before, after: line });
      }
    }
    if (!touched) continue;
    filesChanged++;
    linesChanged += touched;
    if (write) writeFileSync(join(root, path), lines.join(eol), 'utf8');
  }
  return { filesChanged, linesChanged, write, changes };
}
