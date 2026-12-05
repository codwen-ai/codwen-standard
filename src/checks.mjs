// The check engine. A check is one question about a repository, answered declaratively.
//
// Design rule: the FAST types (file-exists … manual-attest) never spawn a process and never touch
// the network, so `codwen check` is a few milliseconds on a whole repository. The DEEP types
// (custom-script, http-probe) run only with `--deep`, so a CI job or a live audit opts in.
import { createFileReader } from './fsread.mjs';
import { hookSurfaces } from './hooks.mjs';

const MAX_FILES = 150;
/** Bytes any single text-match check may scan. Bounds the worst case on very large files. */
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
/** `--deep` scans everything: correct but slow, so it is opt-in. */
const DEEP_MAX_FILES = 200000;
const DEEP_MAX_BYTES = Number.POSITIVE_INFINITY;

const PASS = 'pass';
const FAIL = 'fail';

/** RFC 6901 JSON pointer, the subset we use (`/a/b/0`). */
export function getPointer(obj, pointer) {
  if (!pointer || pointer === '') return obj;
  if (!pointer.startsWith('/')) return undefined;
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

/**
 * Compile a text-match pattern, with optional flags.
 *
 * `flags` exists because a PCRE/Python habit is wrong here: `(?m)^…` is an inline-flag GROUP in those
 * dialects but not in JavaScript (`new RegExp('(?m)^x')` throws "Invalid group"), and the engine passes
 * no flags at all, so `^` anchored to the start of the FILE. Two shipped patterns were broken by exactly
 * that (2026-11-29) and failed forever, which made `codwen issues` file issues nobody could close.
 * @param {string} pattern
 * @param {string} [flags]
 * @returns {RegExp|null} null when the pattern does not compile
 */
function compile(pattern, flags = '') {
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

/** 1-based line number of a character offset, without splitting the whole text. */
function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Present = defined, not null, not an empty string and not an empty array. */
function present(v) {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * Evaluate one declarative rule against a parsed JSON document.
 *
 * The vocabulary is deliberately small and vendor-neutral, so a facet can validate the SHAPE of a
 * declaration it cannot express as a glob or a single regex - "the traffic stages are monotonic", "a
 * revert command is named". Keep it generic: a new rule kind is useful to every facet, a rule kind
 * that names one vendor's config is not.
 * @param {object} doc
 * @param {object} rule
 * @returns {{ ok: boolean, why?: string }}
 */
export function evalRule(doc, rule) {
  const at = rule.pointer ?? '';
  const value = getPointer(doc, at);
  switch (rule.kind) {
    case 'required':
      return present(value) ? { ok: true } : { ok: false, why: `${at || '/'} is required but missing or empty` };
    case 'arrayMin':
      return Array.isArray(value) && value.length >= (rule.min ?? 1)
        ? { ok: true }
        : { ok: false, why: `${at || '/'} needs at least ${rule.min ?? 1} item(s)` };
    case 'monotonic': {
      if (!Array.isArray(value)) return { ok: false, why: `${at || '/'} must be an array` };
      const nums = value.map((item) => (rule.key ? item?.[rule.key] : item));
      if (nums.some((n) => typeof n !== 'number' || Number.isNaN(n))) {
        return { ok: false, why: `${at}${rule.key ? `[].${rule.key}` : '[]'} must all be numbers` };
      }
      const desc = rule.direction === 'desc';
      const strict = rule.strict !== false;
      for (let i = 1; i < nums.length; i++) {
        const good = desc ? (strict ? nums[i] < nums[i - 1] : nums[i] <= nums[i - 1]) : strict ? nums[i] > nums[i - 1] : nums[i] >= nums[i - 1];
        if (!good) {
          return { ok: false, why: `${at}${rule.key ? `[].${rule.key}` : '[]'} must be ${strict ? 'strictly ' : ''}${desc ? 'descending' : 'ascending'} (${nums[i - 1]} -> ${nums[i]})` };
        }
      }
      return { ok: true };
    }
    case 'lastEquals': {
      if (!Array.isArray(value) || value.length === 0) return { ok: false, why: `${at || '/'} must be a non-empty array` };
      const last = rule.key ? value[value.length - 1]?.[rule.key] : value[value.length - 1];
      return JSON.stringify(last) === JSON.stringify(rule.value)
        ? { ok: true }
        : { ok: false, why: `the last ${at}${rule.key ? `[].${rule.key}` : ''} must be ${JSON.stringify(rule.value)} (got ${JSON.stringify(last)})` };
    }
    case 'eachHas': {
      if (!Array.isArray(value)) return { ok: false, why: `${at || '/'} must be an array` };
      const keys = rule.keys ?? [];
      const requireAll = rule.requireAll === true;
      for (let i = 0; i < value.length; i++) {
        const item = value[i] ?? {};
        const have = keys.filter((k) => present(item[k]));
        const ok = requireAll ? have.length === keys.length : have.length >= 1;
        if (!ok) {
          return { ok: false, why: `${at}[${i}] must have ${requireAll ? 'all of' : 'one of'} ${keys.join(', ')}` };
        }
      }
      return { ok: true };
    }
    case 'anyPresent': {
      const ok = (rule.pointers ?? []).some((p) => present(getPointer(doc, p)));
      return ok ? { ok: true } : { ok: false, why: `at least one of ${(rule.pointers ?? []).join(', ')} is required` };
    }
    case 'eachInSet': {
      // Each item of a declaration LIST must carry a value from a known set, under one of several
      // accepted keys, and the offending item is NAMED. This is the shape a fail-closed gate needs:
      // "every corpus declares a licence from the accepted set, or the launch is refused". The
      // neighbours cannot express it - `eachHas` covers presence alone (never a value), `anyPresent`
      // is document-level, and the `json-pointer` `oneOf` check reads ONE value in ONE fixed file and
      // can neither iterate a list nor name the offender.
      if (!Array.isArray(value)) return { ok: false, why: `${at || '/'} must be an array` };
      const keys = rule.keys ?? [];
      // ignoreCase: licence ids (SPDX) are case-insensitive, so a policy that writes them lower-case
      // (cc-by-4.0) must match a set written in canonical SPDX case (CC-BY-4.0).
      const fold = (v) => (rule.ignoreCase ? String(v).trim().toLowerCase() : String(v));
      const allowed = (rule.values ?? []).map(String);
      const allowedFolded = allowed.map(fold);
      const idKey = rule.idKey ?? 'id';
      for (let i = 0; i < value.length; i++) {
        const item = value[i] ?? {};
        const name = present(item[idKey]) ? ` (${item[idKey]})` : '';
        const key = keys.find((k) => present(item[k]));
        if (!key) return { ok: false, why: `${at}[${i}]${name} declares none of: ${keys.join(', ')}` };
        const found = String(item[key]);
        if (!allowedFolded.includes(fold(found))) {
          return { ok: false, why: `${at}[${i}]${name} declares ${key} ${JSON.stringify(found)}, which is not accepted (accepted: ${allowed.join(', ')})` };
        }
      }
      return { ok: true };
    }
    default:
      return { ok: false, why: `unknown rule kind ${JSON.stringify(rule.kind)}` };
  }
}

/**
 * @param {object} check the catalog check
 * @param {object} ctx   { root, glob, attestations, deep, fetchImpl }
 * @returns {{status: string, message?: string, evidence?: string[], fix?: string}}
 */
export async function runCheck(check, ctx) {
  const { root, glob } = ctx;
  const search = (g) => glob(g).filter((p) => !p.endsWith('/'));
  const reader = ctx.reader ?? createFileReader(root);

  switch (check.type) {
    case 'file-exists': {
      const any = check.anyOf ?? (check.path ? [check.path] : []);
      const all = check.allOf ?? [];
      const hits = any.flatMap((g) => search(g));
      const allOk = all.every((g) => search(g).length > 0);
      const anyOk = any.length === 0 ? true : hits.length > 0;
      if (anyOk && allOk) return { status: PASS, evidence: hits.slice(0, 3) };
      return { status: FAIL, evidence: hits.slice(0, 3) };
    }

    case 'file-absent': {
      const hits = (check.anyOf ?? (check.path ? [check.path] : [])).flatMap((g) => search(g));
      return hits.length === 0 ? { status: PASS } : { status: FAIL, evidence: hits.slice(0, 5) };
    }

    case 'json-pointer':
    case 'manifest-field': {
      const file = check.file ?? check.manifest ?? 'package.json';
      const data = reader.json(file);
      if (data === undefined) return { status: FAIL, message: `${file} is not valid JSON` };
      if (data === null) return { status: FAIL, message: `${file} not found` };
      const value = getPointer(data, check.pointer ?? (check.field ? `/${check.field}` : ''));
      if (check.exists === false) {
        return value === undefined ? { status: PASS } : { status: FAIL, evidence: [`${file}${check.pointer ?? ''}`] };
      }
      if (value === undefined) return { status: FAIL, evidence: [file] };
      if (check.equals !== undefined && JSON.stringify(value) !== JSON.stringify(check.equals)) {
        return { status: FAIL, evidence: [`${file}: ${JSON.stringify(value)}`] };
      }
      if (check.matches) {
        const re = compile(check.matches);
        if (!re || !re.test(String(value))) return { status: FAIL, evidence: [`${file}: ${JSON.stringify(value)}`] };
      }
      if (check.oneOf && !check.oneOf.includes(String(value))) {
        return { status: FAIL, evidence: [`${file}: ${JSON.stringify(value)}`] };
      }
      return { status: PASS, evidence: [`${file}: ${JSON.stringify(value)}`.slice(0, 120)] };
    }

    case 'dep-present': {
      const file = check.manifest ?? 'package.json';
      const data = reader.json(file);
      if (!data || data === undefined) return { status: FAIL, message: `${file} not found or invalid` };
      const section = {
        ...(data.dependencies ?? {}),
        ...(data.devDependencies ?? {}),
        ...(data.peerDependencies ?? {}),
        ...(data.optionalDependencies ?? {}),
      };
      const deps = check.deps ?? [];
      const hits = deps.filter((d) => d in section);
      return hits.length > 0 ? { status: PASS, evidence: hits } : { status: FAIL, evidence: deps };
    }

    case 'script-present': {
      const file = check.manifest ?? 'package.json';
      const data = reader.json(file);
      if (!data || data === undefined) return { status: FAIL, message: `${file} not found or invalid` };
      const has = Boolean(data.scripts && data.scripts[check.script]);
      return has ? { status: PASS, evidence: [`${check.script}: ${data.scripts[check.script]}`.slice(0, 120)] } : { status: FAIL };
    }

    case 'text-match': {
      const re = compile(check.pattern, check.flags ?? '');
      if (!re) {
        return {
          status: FAIL,
          message: `invalid regex ${JSON.stringify(check.pattern)}${check.flags ? ` with flags ${JSON.stringify(check.flags)}` : ''}`,
        };
      }
      const mode = check.mode ?? 'any';
      const min = check.minMatches ?? 1;
      const maxFiles = ctx.deep ? DEEP_MAX_FILES : MAX_FILES;
      const maxBytes = ctx.deep ? DEEP_MAX_BYTES : MAX_TOTAL_BYTES;
      // `file` names ONE path, `globs` a set; both run through the same globber. `file` used to be
      // silently ignored here, so a check that read as "this file" actually scanned the whole tree
      // (caught 2026-11-29 by reading what the field did, not what it promised).
      const patterns = check.file ? [check.file] : (check.globs ?? ['**/*']);
      const candidates = patterns.flatMap((g) => search(g));
      const files = candidates.slice(0, maxFiles);
      const matched = [];
      let bytes = 0;
      for (const f of files) {
        const text = reader.text(f);
        if (text == null) continue;
        bytes += text.length;
        // `exec` on the whole text avoids allocating a line array per file (the dominant cost on a
        // repository with large sources); the line number is derived only when there is a match.
        const m = re.exec(text);
        if (m) matched.push(`${f}:${lineOf(text, m.index)}`);
        // `any` can stop at the first hit; `none` fails at the first hit; `all` must see every file.
        if (mode !== 'all' && matched.length > 0) break;
        if (bytes > maxBytes) break;
      }
      const truncated = candidates.length > files.length || bytes > maxBytes;
      let ok;
      if (mode === 'all') ok = files.length > 0 && matched.length === files.length;
      else if (mode === 'none') ok = matched.length === 0;
      else ok = matched.length >= min;
      // Never report a sampled scan as a fact. A truncated `none`/`all` scan (or an `any` that found
      // nothing) is inconclusive: say so instead of claiming a pass.
      if (truncated && !(mode === 'any' && matched.length > 0)) {
        return {
          status: 'info',
          message: `${check.message} (inconclusive: scanned ${files.length} of ${candidates.length} file(s); re-run with --deep)`,
          evidence: matched.slice(0, 5),
        };
      }
      return { status: ok ? PASS : FAIL, evidence: matched.slice(0, 5) };
    }

    case 'hook-scoped': {
      // `what: 'staged' | 'parallel'`. The files are resolved from core.hooksPath, the known hook dirs
      // and the standalone managers, and a one-line delegate hook is followed to its script — the
      // narrow `.husky/pre-commit` scan reported a false failure on four repositories here.
      const surfaces = hookSurfaces(root);
      const what = check.what === 'parallel' ? 'parallel' : 'staged';
      if (!surfaces.exists) {
        return {
          status: 'info',
          message: `no git hook surface found (checked ${surfaces.sources.length} candidate(s)); nothing to scope`,
          evidence: surfaces.sources.slice(0, 5),
        };
      }
      // A hook that only takes a lock or prints a banner does no file work, so "scoped to staged
      // files" is not applicable — reporting it as a failure would train people to ignore the check.
      if (!surfaces.work) {
        return {
          status: 'info',
          message: `hook surfaces do no lint/format/test work; ${what} scoping is not applicable`,
          evidence: surfaces.files.slice(0, 5).map((f) => f.path),
        };
      }
      const hit = surfaces.files.filter((f) => f[what]);
      if (hit.length) {
        return { status: PASS, evidence: hit.slice(0, 5).map((f) => `${f.path}${f.via ? ` (via ${f.via})` : ''}`) };
      }
      return {
        status: FAIL,
        message: `${check.message} (${surfaces.files.length} hook surface(s) read, none ${what === 'staged' ? 'scoped to staged files' : 'parallel'})`,
        evidence: surfaces.files.slice(0, 5).map((f) => f.path),
      };
    }

    case 'cache-configured': {
      // A glob+regex `text-match` cannot see the real mechanism, and on five repositories here it
      // reported a failure on a repo that was correct: the cache lived in a REUSABLE workflow
      // (`uses: org/repo/.github/workflows/x.yml`), or a deliberate cold-run was configured
      // (`*_NO_CACHE=1`), or the repo builds nothing that caches (no turbo/nx). All three become
      // `info` here, so only a genuine absence is a failure.
      const cacheRe = /(actions\/cache|TURBO_TOKEN|TURBO_TEAM|TURBO_API|remoteCache|remote-cache|nx-cloud|NX_CLOUD|Swatinem\/rust-cache|rust-cache)/;
      const reusableRe = /uses:\s+[\w.-]+\/[\w.-]+\/\.github\/workflows\//;
      const optOutRe = /\b[A-Z_]*NO_?CACHE[A-Z_]*\s*[:=]\s*['"]?1/;
      const files = search('.github/workflows/*');
      const texts = files.map((f) => ({ f, text: reader.text(f) ?? '' })).filter((t) => t.text);
      const hit = texts.filter((t) => cacheRe.test(t.text)).map((t) => t.f);
      if (hit.length) return { status: PASS, evidence: hit.slice(0, 5) };
      const reusable = texts.filter((t) => reusableRe.test(t.text)).map((t) => t.f);
      if (reusable.length) {
        return {
          status: 'info',
          message: 'no cache in this repo, but a reusable workflow is referenced and may carry it',
          evidence: reusable.slice(0, 3),
        };
      }
      const optOut = texts.filter((t) => optOutRe.test(t.text)).map((t) => t.f);
      if (optOut.length) {
        return { status: 'info', message: 'a deliberate cold-run is configured; a cache is intentionally not used', evidence: optOut.slice(0, 3) };
      }
      const builds = search('turbo.json').concat(search('turbo.jsonc'), search('nx.json'));
      if (!builds.length) {
        return { status: 'info', message: 'no turbo/nx pipeline; there is no build output to cache remotely' };
      }
      return { status: FAIL, message: check.message, evidence: files.slice(0, 5) };
    }

    case 'hook-timing': {
      // Timing evidence usually lives where the hook lives (HIDE prints `elapsed` from
      // `.husky/pre-commit`), which the glob-only scan could not see because the file is not under the
      // scanned patterns. Both the resolved hook surfaces and `check.globs` count.
      const re = compile(check.pattern ?? '(elapsed|duration|timings?|took|wall\\s*time|date \\+%s|stopwatch|measure-command)');
      if (!re) return { status: FAIL, message: `invalid regex ${JSON.stringify(check.pattern)}` };
      const surfaces = hookSurfaces(root);
      const hookHit = surfaces.files.filter((f) => re.test(f.text)).map((f) => f.path);
      const globHit = [];
      for (const f of (check.globs ?? []).flatMap((g) => search(g)).slice(0, MAX_FILES)) {
        const text = reader.text(f);
        if (text != null && re.test(text)) globHit.push(f);
      }
      const hit = [...hookHit, ...globHit];
      if (hit.length) return { status: PASS, evidence: hit.slice(0, 5) };
      if (!surfaces.exists && !(check.globs ?? []).length) {
        return { status: 'info', message: 'no hook surface and no globs to scan; nothing to time' };
      }
      return { status: FAIL, message: check.message, evidence: surfaces.files.slice(0, 3).map((f) => f.path) };
    }

    case 'manual-attest': {
      const key = check.key ?? `${check.__facetId}.${check.id}`;
      const a = ctx.attestations?.[key];
      return a ? { status: PASS, evidence: [`attested by ${a.by ?? '?'}${a.at ? ` on ${a.at}` : ''}`] } : { status: FAIL };
    }

    case 'json-rules': {
      // Validate the SHAPE of a declaration document with a small, vendor-neutral rule set. A missing
      // declaration is `info` (a sibling `file-exists` check reports the absence); a declaration that
      // exists but breaks a rule is a genuine `fail` naming the file.
      const candidates = check.files ?? (check.file ? [check.file] : []);
      let found = null;
      for (const f of candidates) {
        const data = reader.json(f);
        if (data !== null && data !== undefined && !Array.isArray(data)) {
          found = { file: f, data };
          break;
        }
      }
      if (!found) {
        return {
          status: 'info',
          message: `${check.message} (no declaration file found among ${candidates.join(', ') || '(none declared)'})`,
        };
      }
      for (const rule of check.rules ?? []) {
        const verdict = evalRule(found.data, rule);
        if (!verdict.ok) {
          return { status: FAIL, message: `${check.message}: ${verdict.why}`, evidence: [found.file] };
        }
      }
      return { status: PASS, evidence: [found.file] };
    }

    case 'custom-script': {
      if (!ctx.deep) return { status: 'skip', message: 'deep check — run with --deep' };
      if (!ctx.runCommand) return { status: 'skip', message: 'no command runner available' };
      const res = await ctx.runCommand(check.cmd, { timeoutMs: check.timeoutMs ?? 120000 });
      const ok = res.code === (check.expectExit ?? 0);
      return { status: ok ? PASS : FAIL, evidence: [`exit ${res.code}`, ...(res.tail ? [res.tail.slice(0, 400)] : [])] };
    }

    case 'http-probe': {
      if (!ctx.deep) return { status: 'skip', message: 'deep check — run with --deep' };
      const url = ctx.expandUrl ? ctx.expandUrl(check.url) : check.url;
      if (!url || !/^https?:\/\//.test(url)) return { status: 'skip', message: `no absolute URL (${url ?? 'empty'})` };
      try {
        const res = await fetch(url, { method: check.method ?? 'GET', redirect: 'manual' });
        const want = check.status ?? 200;
        return res.status === want
          ? { status: PASS, evidence: [`${res.status} ${url}`] }
          : { status: FAIL, evidence: [`${res.status} ${url}`] };
      } catch (err) {
        return { status: FAIL, evidence: [String(err.message ?? err).slice(0, 200)] };
      }
    }

    default:
      return { status: 'skip', message: `unknown check type ${check.type}` };
  }
}
