// One shared, bounded file-content cache per run.
//
// The same files are read by several checks (.gitignore by three facets, README by two), so reading
// once and counting the bytes once is both faster and the honest way to bound memory.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function createFileReader(root, { maxFileBytes = 256 * 1024, maxTotalBytes = 200 * 1024 * 1024 } = {}) {
  const cache = new Map();
  let total = 0;
  return {
    /** File text, or null when missing or larger than `maxFileBytes`. Over the cache budget the
     *  text is still returned — it is simply not retained, so a check is never silently starved. */
    text(rel) {
      if (cache.has(rel)) return cache.get(rel);
      try {
        const abs = join(root, rel);
        const st = statSync(abs);
        if (st.isFile() && st.size <= maxFileBytes) {
          const value = readFileSync(abs, 'utf8');
          if (total + st.size <= maxTotalBytes) {
            cache.set(rel, value);
            total += st.size;
          }
          return value;
        }
      } catch {
        /* fall through to a cached null */
      }
      cache.set(rel, null);
      return null;
    },
    /** Parsed JSON, or null when missing, `undefined` when unparseable. */
    json(rel) {
      const t = this.text(rel);
      if (t == null) return null;
      try {
        return JSON.parse(t);
      } catch {
        return undefined;
      }
    },
    stats: () => ({ files: cache.size, bytes: total }),
  };
}
