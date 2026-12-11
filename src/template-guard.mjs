// template-guard.mjs - refuse a generated template that spawns a child process without `windowsHide`.
//
// Why this exists: on Windows a child process spawned from a parent that has NO console (a git hook,
// an editor, a GUI host) FLASHES a console window whenever the options object omits `windowsHide`. The
// generated shims (`scripts/codwen.mjs`, the ledger shim, the ledger gate, the rename guard) run on
// every `codwen` call and from git hooks, and a consumer cannot fix the file by hand because
// `codwen init` / `codwen track init` regenerates it. So the defect is refused at the SOURCE: the text
// under `templates/` is exactly what the generator copies, so a spawn-like call whose options omit
// `windowsHide` is a finding here, before it reaches a repository.
//
// The scanner is deliberately text-only (no AST, no dependency): the templates are a handful of files
// with one obvious call shape, and a scan that is explained is safer than a parser this zero-dependency
// package must not take. It reads each file's `child_process` imports FIRST, so a `.exec(...)` on a
// RegExp (see templates/brand/scripts/icon-sizes.mjs) is never mistaken for `child_process.exec`, and a
// file that imports nothing from `child_process` is not scanned at all.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_ROOT } from './catalog.mjs';

/** The child_process entry points that can flash a console on Windows. */
export const SPAWN_NAMES = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

/**
 * The generated shims this repository ships, which must stay in step with the templates they are
 * copied from. Only those that exist are read, so a repository using only some of them is fine.
 */
export const GENERATED_SHIMS = [
  'scripts/codwen.mjs',
  'scripts/track.mjs',
  'scripts/handoff.mjs',
  'scripts/memory.mjs',
  'scripts/check-ledger.mjs',
  'scripts/verify-provenance.mjs',
];

/**
 * The bindings a file imports from `child_process`, so only those names count as spawners.
 * Handles the named form (`import { spawnSync } from 'node:child_process'`), `as` aliases, and a
 * namespace import (`import * as cp from 'child_process'`).
 * @param {string} text
 * @returns {{ names: Set<string>, namespace: string|null }}
 */
export function childProcessBindings(text) {
  const names = new Set();
  let namespace = null;
  const named = /import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]/g;
  let m;
  while ((m = named.exec(text))) {
    for (const part of m[1].split(',')) {
      const token = part.trim();
      if (!token) continue;
      const aliased = /\bas\s+([A-Za-z_$][\w$]*)\s*$/.exec(token);
      names.add(aliased ? aliased[1] : token.split(/\s+/)[0]);
    }
  }
  const ns = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"](?:node:)?child_process['"]/.exec(text);
  if (ns) namespace = ns[1];
  return { names, namespace };
}

/** Skip a quoted or template literal starting at `i` (the opening quote); returns the closing index. */
function skipString(text, i) {
  const quote = text[i];
  for (i += 1; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return text.length;
}

function skipLineComment(text, i) {
  const nl = text.indexOf('\n', i);
  return nl === -1 ? text.length : nl;
}

function skipBlockComment(text, i) {
  const end = text.indexOf('*/', i + 2);
  return end === -1 ? text.length : end + 1;
}

/** The argument text of a call whose `(` is at `open`, up to the matching `)`, ignoring strings/comments. */
function readCallArgs(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      i = skipString(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/**
 * Every `child_process` call in `text` whose options omit `windowsHide`. A file that imports nothing
 * from `child_process` has no such calls and yields an empty list.
 * @param {string} text
 * @returns {Array<{name: string, index: number, line: number, args: string}>}
 */
export function unhiddenSpawns(text) {
  const { names, namespace } = childProcessBindings(text);
  if (names.size === 0 && !namespace) return [];
  const out = [];
  const consider = (name, open) => {
    const args = readCallArgs(text, open);
    if (args === null) return; // no matching paren: not a call we can judge
    if (/\bwindowsHide\b/.test(args)) return;
    out.push({ name, index: open, line: lineOf(text, open), args });
  };
  for (const name of SPAWN_NAMES) {
    if (names.has(name)) {
      const re = new RegExp(`(?<![\\w.$])${name}\\s*\\(`, 'g');
      let m;
      while ((m = re.exec(text))) consider(name, m.index + m[0].length - 1);
    }
    if (namespace) {
      const re = new RegExp(`(?<![\\w.$])${namespace}\\s*\\.\\s*${name}\\s*\\(`, 'g');
      let m;
      while ((m = re.exec(text))) consider(name, m.index + m[0].length - 1);
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * The findings for a set of `{ path, text }` sources: one per spawn call missing `windowsHide`.
 * @param {Array<{path: string, text: string}>} sources
 * @returns {Array<{path: string, line: number, name: string}>}
 */
export function guardSources(sources) {
  const findings = [];
  for (const source of sources) {
    for (const call of unhiddenSpawns(source.text)) {
      findings.push({ path: source.path, line: call.line, name: call.name });
    }
  }
  return findings;
}

/** Recursively list every `.mjs` file under `dir`. */
function listMjs(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) listMjs(full, out);
    else if (name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

/**
 * The generator surface to guard: every template `.mjs` plus this repository's generated shims that
 * exist. This is the set the self-test scans, so a new template is covered without a test edit.
 * @param {string} [root]
 * @returns {Array<{path: string, text: string}>}
 */
export function guardSourcesFromPackage(root = PACKAGE_ROOT) {
  const sources = [];
  for (const file of listMjs(join(root, 'templates'))) {
    sources.push({ path: file, text: readFileSync(file, 'utf8') });
  }
  for (const rel of GENERATED_SHIMS) {
    const file = join(root, rel);
    if (existsSync(file)) sources.push({ path: file, text: readFileSync(file, 'utf8') });
  }
  return sources;
}
