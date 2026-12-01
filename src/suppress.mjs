// Machine codes and explicit suppression - generic for EVERY facet.
//
// Two problems this solves, both invisible in a report that only says `fail`:
//   1. a finding has no stable identity, so nothing can reference it (a tracker, a waiver, a
//      suppression, a CI annotation);
//   2. there is no way to say "we know, and here is why" that is auditable - an ad-hoc keyword
//      suppression hides the finding and leaves no evidence.
//
// A CODE is stable: a check may declare `"code": "CX-ENV-001"`, otherwise it is derived from
// `<facetId>#<checkId>`, so the same catalog always yields the same code and a suppression written
// today still matches tomorrow.
//
// SUPPRESSION is explicit and reasoned, and the engine reports it instead of hiding it:
//   - repository-global: `codwen.standard.json` -> `suppress: [{ code, reason }]`;
//   - file-scoped:       an inline comment `codwen-standard: allow CX-ENV-001 -- <reason>`.
// A suppression with no reason is itself a finding (`CX-SUP-001`), and a facet or check marked
// `suppressible: false` cannot be suppressed at all - resolving it is a code or config change,
// never a marker.
//
// Everything here is data-driven: no facet is special-cased, so a new facet inherits codes and
// suppression with no change to this file.

/** `CX-<namespace>-<number>`: the namespace is 2-6 A-Z0-9, the number 2-6 digits. */
export const CODE_RE = /^CX-[A-Z0-9]{2,6}-\d{2,6}$/;

/** The inline marker a target repository writes next to the offending file/line. */
export const MARKER = 'codwen-standard: allow';
const MARKER_RE = /codwen-standard:\s*allow\s+(.*)$/;

/**
 * Fixed engine codes for a malformed or dishonest suppression. These are NOT facet codes: they belong
 * to the standard itself and are always reported, never suppressible.
 */
export const SUPPRESSION_CODES = {
  emptyReason: 'CX-SUP-001',
  nonSuppressible: 'CX-SUP-002',
  unknownCode: 'CX-SUP-003',
  malformed: 'CX-SUP-004',
};

/** How close an inline marker must be to the offending line to count as "next to" it. */
export const LINE_PROXIMITY = 5;

/** FNV-1a 32-bit - a tiny, dependency-free, deterministic hash. */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The namespace token for a facet id: the last segment, alnum, uppercased, 3 chars (padded). */
function namespaceOf(facetId) {
  const seg = String(facetId ?? '').split('.').pop() ?? '';
  const clean = seg.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return (clean.slice(0, 3) || 'GEN').padEnd(3, 'X');
}

/**
 * Derive the stable code for a check that does not declare one.
 * @param {string} facetId
 * @param {string} checkId
 */
export function deriveCode(facetId, checkId) {
  const n = fnv1a(`${facetId}#${checkId}`) % 1000;
  return `CX-${namespaceOf(facetId)}-${String(n).padStart(3, '0')}`;
}

/** The code of a check: an explicit, well-formed `code` wins, otherwise the derivation. */
export function codeOf(facet, check) {
  if (check && typeof check.code === 'string' && CODE_RE.test(check.code)) return check.code;
  return deriveCode(facet?.id, check?.id);
}

/** A facet (or a single check) may refuse suppression; the default is suppressible. */
export function isSuppressible(facet, check) {
  if (check && check.suppressible === false) return false;
  return facet?.suppressible !== false;
}

/** Every code the catalog can emit, with the facet/check that owns it and whether it is suppressible. */
export function codeIndex(catalog) {
  const index = new Map();
  for (const facet of catalog?.facets ?? []) {
    for (const check of facet.checks ?? []) {
      const code = codeOf(facet, check);
      if (!index.has(code)) {
        index.set(code, { code, facetId: facet.id, checkId: check.id, suppressible: isSuppressible(facet, check) });
      }
    }
  }
  return index;
}

/** Parse every inline marker in one file's text. Returns raw entries (codes + reason + line). */
export function parseMarkers(text, file) {
  const out = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = MARKER_RE.exec(lines[i]);
    if (!m) continue;
    // Drop the trailing comment terminator (`-->`, `*/`, `#`, `>`) the marker may carry.
    const rest = m[1].replace(/[\s*/#>]+$/, '').trim();
    const dash = rest.indexOf('--');
    const codesPart = dash === -1 ? rest : rest.slice(0, dash);
    const reason = (dash === -1 ? '' : rest.slice(dash + 2)).trim();
    const codes = codesPart
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({ file, line: i + 1, codes, reason, hasReason: reason.length > 0 });
  }
  return out;
}

/** Extensions (and basenames) that can carry a comment; a JSON or binary file cannot. */
const COMMENTABLE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'md', 'mdx', 'yml', 'yaml', 'txt', 'sh', 'bash', 'zsh',
  'ps1', 'psm1', 'kt', 'kts', 'swift', 'rs', 'py', 'go', 'toml', 'cfg', 'ini', 'gradle', 'sql', 'cs',
  'java', 'rb', 'php', 'vue', 'svelte', 'astro', 'html', 'css', 'scss', 'dockerfile', 'prisma',
]);
function isCommentable(rel) {
  const base = rel.split('/').pop() ?? rel;
  if (base.startsWith('.env') || base === '.gitignore' || base === '.gitattributes' || base === 'Dockerfile') return true;
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
  return COMMENTABLE_EXT.has(ext);
}

const MAX_SUPPRESS_FILES = 4000;
const DEEP_MAX_SUPPRESS_FILES = 200000;
const MAX_SUPPRESS_BYTES = 16 * 1024 * 1024;

/**
 * Collect every suppression a repository declares, validated.
 *
 * @param {object} args
 * @param {object} args.standard  the parsed `codwen.standard.json`
 * @param {object} args.catalog   the loaded catalog (for the code index)
 * @param {string[]} args.fileList repository-relative files
 * @param {object} args.reader    the shared bounded reader
 * @param {boolean} [args.deep]
 * @returns {{ entries: object[], invalid: object[], byCode: Map<string, object>, inline: object[] }}
 *   `entries` are the VALID suppressions, `invalid` the ones that are themselves findings.
 */
export function collectSuppressions({ standard = {}, catalog, fileList = [], reader, deep = false } = {}) {
  const index = codeIndex(catalog);
  const entries = [];
  const invalid = [];

  const seen = (code) => index.get(code);
  const validate = (rec) => {
    const scope = rec.source === 'inline' ? `${rec.file}:${rec.line}` : 'codwen.standard.json';
    if (!rec.code || !CODE_RE.test(rec.code)) {
      invalid.push({ ...rec, code: SUPPRESSION_CODES.malformed, target: rec.code ?? '', problem: `suppression at ${scope} names no valid code ("${rec.code ?? ''}")`, });
      return;
    }
    if (!rec.reason || !rec.reason.trim()) {
      invalid.push({ ...rec, target: rec.code, problem: `suppression of ${rec.code} at ${scope} has no reason (write '-- <why>')`, code: SUPPRESSION_CODES.emptyReason });
      return;
    }
    const meta = seen(rec.code);
    if (!meta) {
      invalid.push({ ...rec, target: rec.code, problem: `suppression at ${scope} names ${rec.code}, which the catalog does not define`, code: SUPPRESSION_CODES.unknownCode });
      return;
    }
    if (!meta.suppressible) {
      invalid.push({ ...rec, target: rec.code, problem: `suppression at ${scope} targets ${rec.code} (${meta.facetId}#${meta.checkId}), which is non-suppressible`, code: SUPPRESSION_CODES.nonSuppressible });
      return;
    }
    return true;
  };

  // 1. repository-global suppressions from codwen.standard.json
  for (const raw of standard.suppress ?? []) {
    const rec = { source: 'manifest', code: String(raw?.code ?? '').trim(), reason: String(raw?.reason ?? ''), by: raw?.by ?? null, until: raw?.until ?? null };
    if (validate(rec)) entries.push(rec);
  }

  // 2. file-scoped inline markers. Bounded: reading every source file is the same order of work the
  //    `text-match` checks already do, and the caps keep it honest on a very large tree.
  const inline = [];
  const maxFiles = deep ? DEEP_MAX_SUPPRESS_FILES : MAX_SUPPRESS_FILES;
  let bytes = 0;
  let scanned = 0;
  for (const rel of fileList) {
    if (scanned >= maxFiles || bytes > MAX_SUPPRESS_BYTES) break;
    if (!isCommentable(rel)) continue;
    const text = reader?.text ? reader.text(rel) : null;
    if (text == null) continue;
    scanned++;
    bytes += text.length;
    for (const marker of parseMarkers(text, rel)) {
      for (const code of marker.codes) {
        const rec = { source: 'inline', code, reason: marker.reason, file: marker.file, line: marker.line, by: null, until: null };
        if (validate(rec)) {
          entries.push(rec);
          inline.push(rec);
        }
      }
    }
  }

  const byCode = new Map();
  for (const e of entries) if (!byCode.has(e.code)) byCode.set(e.code, e);

  return { entries, invalid, byCode, inline };
}

/** Split one evidence string (`path:line` or `path`) into a file and an optional line. */
function evidenceLoc(ev) {
  const m = /^(.*):(\d+)$/.exec(String(ev ?? ''));
  if (m) return { file: m[1], line: Number(m[2]) };
  return { file: String(ev ?? ''), line: null };
}

/**
 * Decide whether a finding may be suppressed, and by what.
 * @param {string} code
 * @param {string[]} evidence
 * @param {object} collected  the result of collectSuppressions()
 * @returns {{ reason: string, source: string, at: string }|null}
 */
export function findSuppression(code, evidence, collected) {
  if (!collected || !code) return null;
  const manifest = collected.byCode.get(code);
  if (manifest && manifest.source === 'manifest') {
    return { reason: manifest.reason, source: 'manifest', at: 'codwen.standard.json' };
  }
  const locs = (evidence ?? []).map(evidenceLoc);
  for (const rec of collected.entries) {
    if (rec.code !== code) continue;
    if (rec.source !== 'inline') continue;
    for (const loc of locs) {
      if (loc.file !== rec.file) continue;
      if (loc.line == null || rec.line == null) return { reason: rec.reason, source: 'inline', at: `${rec.file}:${rec.line}` };
      if (Math.abs(loc.line - rec.line) <= LINE_PROXIMITY) return { reason: rec.reason, source: 'inline', at: `${rec.file}:${rec.line}` };
    }
  }
  return null;
}
