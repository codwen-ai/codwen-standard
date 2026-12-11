// drift.mjs - the fleet drift report: which repositories are BEHIND the current templates and shims.
//
// A generated file is a copy of a template: `scripts/codwen.mjs`, `scripts/<kind>.mjs`,
// `scripts/check-ledger.mjs` and `scripts/verify-provenance.mjs` all come from `templates/`, and
// `codwen.standard.json` pins the catalog version a repository onboarded against. When a template
// changes, every repository that already carries the old copy is BEHIND it, and nothing in a normal
// `codwen check` says so -- a check answers "is this repository missing a facet", never "is this
// repository's tooling older than the one that shipped". This module answers exactly that, across a set
// of roots, in the same shape the `fleet` and `dead-probes` reports use (`--json` / `--md`).
import { readFileSync, existsSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { PACKAGE_ROOT, loadCatalog } from './catalog.mjs';
import { STANDARD_FILENAME } from './manifest.mjs';

const TEMPLATES_DIR = join(PACKAGE_ROOT, 'templates', 'scripts');

/** Shims copied VERBATIM from one template file. */
const VERBATIM_SHIMS = [
  { file: 'scripts/codwen.mjs', template: 'codwen.mjs' },
  { file: 'scripts/check-ledger.mjs', template: 'check-ledger.mjs' },
  { file: 'scripts/verify-provenance.mjs', template: 'verify-provenance.mjs' },
];

/** The ledger shim is generated once PER KIND from one template, with `__KIND__` substituted. */
const LEDGER_KINDS = ['track', 'handoff', 'memory'];
const LEDGER_TEMPLATE = 'track.mjs';
const KIND_PLACEHOLDER = '__KIND__';

function readTemplate(name) {
  return readFileSync(join(TEMPLATES_DIR, name), 'utf8');
}

/** Normalise line endings so a CRLF checkout is not reported as drift from an LF template. */
function normalise(text) {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Every generated shim, each with a function returning its CURRENT expected content. Recomputed per
 * call so a template edited between runs is picked up.
 * @returns {Array<{file: string, expected: () => string}>}
 */
export function shimSet() {
  const out = VERBATIM_SHIMS.map((s) => ({ file: s.file, expected: () => readTemplate(s.template) }));
  for (const kind of LEDGER_KINDS) {
    out.push({ file: `scripts/${kind}.mjs`, expected: () => readTemplate(LEDGER_TEMPLATE).replaceAll(KIND_PLACEHOLDER, kind) });
  }
  return out;
}

/**
 * Parse a pinned range (`^1.9.0`, `~1.9.0`, `>=1.9.0`, `1.9.0`, `*`) to its lowest version, or null
 * when there is no version to read. A range with several bounds reports the lowest one.
 * @param {unknown} range
 * @returns {{major: number, minor: number, patch: number, raw: string}|null}
 */
export function pinFloor(range) {
  if (typeof range !== 'string') return null;
  const re = /(\d+)\.(\d+)\.(\d+)/g;
  let best = null;
  let m;
  while ((m = re.exec(range))) {
    const v = { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), raw: m[0] };
    if (!best || compareVersion(v, best) < 0) best = v;
  }
  return best;
}

function compareVersion(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/**
 * The drift of ONE repository against the current templates.
 * A shim the repository does NOT carry is absence, not drift. A repository with no
 * `codwen.standard.json` is reported as not onboarded (a fact), never as current or behind by pin.
 * @param {string} root
 * @param {{shims?: Array<object>, catalogVersion?: string}} [opts]
 * @returns {{root: string, name: string, exists: boolean, onboarded: boolean, behind: boolean, drifts: Array<object>}}
 */
export function scanRepoDrift(root, { shims = shimSet(), catalogVersion } = {}) {
  const exists = existsSync(root);
  const drifts = [];
  for (const shim of shims) {
    const dest = join(root, shim.file);
    if (!existsSync(dest)) continue; // not adopted here: absence is not drift
    const actual = normalise(readFileSync(dest, 'utf8'));
    if (actual !== normalise(shim.expected())) drifts.push({ file: shim.file, reason: 'stale-shim' });
  }
  const standardPath = join(root, STANDARD_FILENAME);
  const onboarded = existsSync(standardPath);
  if (onboarded && catalogVersion) {
    let pinned = null;
    try {
      pinned = JSON.parse(readFileSync(standardPath, 'utf8')).standard ?? null;
    } catch {
      pinned = null; // an unreadable document is not a drift claim we can make
    }
    const floor = pinFloor(pinned);
    const current = pinFloor(catalogVersion);
    if (floor && current && compareVersion(floor, current) < 0) {
      drifts.push({ file: STANDARD_FILENAME, reason: 'standard-pin', pinned, current: catalogVersion });
    }
  }
  return { root, name: basename(resolve(root)), exists, onboarded, behind: drifts.length > 0, drifts };
}

/**
 * The drift across several roots, in the order given.
 * @param {{roots?: string[], catalog?: object}} [opts]
 * @returns {{generatedAt: string, current: object, repos: Array<object>, totals: object}}
 */
export function collectDrift({ roots = [], catalog } = {}) {
  const cat = catalog ?? loadCatalog();
  const catalogVersion = cat?.manifest?.catalogVersion ?? null;
  const shims = shimSet();
  const repos = roots.map((root) => scanRepoDrift(root, { shims, catalogVersion }));
  return {
    generatedAt: new Date().toISOString(),
    current: { catalogVersion, shims: shims.map((s) => s.file) },
    repos,
    totals: {
      repos: repos.length,
      behind: repos.filter((r) => r.behind).length,
      current: repos.filter((r) => !r.behind).length,
    },
  };
}

/** Exit code = 1 when any repository is behind, 0 otherwise. Mirrors the other fleet surfaces. */
export function driftExitCode(report) {
  return (report?.totals?.behind ?? 0) > 0 ? 1 : 0;
}

/** The human form: one block per repository, BEHIND first-class so a reader can act on it. */
export function renderDrift(report) {
  const lines = [];
  lines.push(
    `codwen drift - ${report.totals.behind}/${report.totals.repos} repository(ies) behind the current template${report.current.catalogVersion ? ` (standard ${report.current.catalogVersion})` : ''}`,
  );
  for (const repo of report.repos) {
    lines.push('');
    lines.push(`${repo.behind ? 'BEHIND ' : 'CURRENT'} ${repo.name}${repo.root ? ` (${repo.root})` : ''}`);
    if (!repo.behind) lines.push('  - up to date');
    for (const d of repo.drifts) {
      if (d.reason === 'standard-pin') lines.push(`  - ${d.file}: pinned ${d.pinned} is below the current ${d.current}`);
      else lines.push(`  - ${d.file}: differs from the current template (regenerate it)`);
    }
  }
  lines.push('');
  lines.push(`totals: ${report.totals.behind} behind, ${report.totals.current} current`);
  return `${lines.join('\n')}\n`;
}

/** The fleet as a Markdown table, for a job summary or a static page. */
export function renderDriftMd(report) {
  const lines = [];
  lines.push(`# Fleet drift (${report.totals.behind}/${report.totals.repos} behind, standard ${report.current.catalogVersion ?? '?'})`);
  lines.push('');
  lines.push('| repository | onboarded | verdict | drift |');
  lines.push('| --- | --- | --- | --- |');
  for (const repo of report.repos) {
    const drift = repo.drifts.map((d) => d.file).join(', ') || '-';
    lines.push(`| \`${repo.name}\` | ${repo.onboarded ? 'yes' : 'no'} | ${repo.behind ? '**behind**' : 'current'} | ${drift} |`);
  }
  return `${lines.join('\n')}\n`;
}
