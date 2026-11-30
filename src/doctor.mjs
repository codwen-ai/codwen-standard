// doctor.mjs - a fleet-wide health check over Codwen ledgers.
//
// One repo already knows how to check itself: `checkLedger` folds a `*.ledger.jsonl`
// and compares every declared view against a fresh fold, reporting a hand-edited
// view, a malformed line, a torn record or an open dependency as a FINDING. This
// module does the same ACROSS repos: it reads each repo's `.agentq/ledgers.json`
// (the same registry the writer reads, via `loadRegistry`), runs the engine's own
// `checkLedger` on every ledger it declares, and folds the result into one report
// a human or a gate can act on.
//
// It is deliberately thin: the ONE definition of what is wrong with a ledger lives
// in ledger.mjs. A doctor that re-implemented the checks could disagree with the
// writer, and a checker that disagrees with the thing it checks is worse than none.
// Here the doctor only AGGREGATES - collect, count, render, exit.
import { readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { loadRegistry, checkLedger } from './ledger.mjs';

// ---------------------------------------------------------------- scanning
// One ledger, normalised to the shape a report carries. `checkLedger` already
// returns records/items/findings; this adds the registry's id/kind/path so a
// reader never has to walk back to the registry to name what it is looking at.
function normaliseLedger(def, checked) {
    return {
        id: def.id,
        kind: def.kind,
        path: def.path,
        records: checked.records,
        items: checked.items,
        findings: checked.findings,
    };
}

function totalsFor(ledgers) {
    const totals = { ledgers: ledgers.length, records: 0, items: 0, findings: 0 };
    for (const l of ledgers) {
        totals.records += l.records || 0;
        totals.items += l.items || 0;
        totals.findings += (l.findings || []).length;
    }
    return totals;
}

/**
 * Check every ledger one repository declares in `.agentq/ledgers.json`.
 * A repo with no registry (or an empty one) yields zero ledgers and zero findings -
 * a missing registry is not a defect, most repos carry no ledger at all.
 * @param {string} root repository root
 * @returns {{repo: string, root: string, ledgers: Array<object>, totals: object}}
 */
export function scanLedgers(root) {
    const registry = loadRegistry(root);
    const ledgers = [];
    for (const def of registry.ledgers || []) {
        let checked;
        try {
            checked = checkLedger(root, def);
        } catch (e) {
            // A registry entry that the engine cannot even read is a finding, not
            // a crash: one bad repo must never take the whole fleet scan down.
            checked = { records: 0, items: 0, findings: [{ kind: 'unreadable-ledger', ref: def.path, detail: e.message }] };
        }
        ledgers.push(normaliseLedger(def, checked));
    }
    return { repo: basename(root), root, ledgers, totals: totalsFor(ledgers) };
}

/**
 * Check the ledgers of several repositories, in the order given.
 * @param {string[]} roots repository roots
 * @returns {Array<object>} one report per root
 */
export function scanFleet(roots = []) {
    return roots.map((root) => scanLedgers(root));
}

// ---------------------------------------------------------------- index
// The merged cross-repo index lives at ~/.codai/coord/trackers/index.json (the
// same path tracker-lint.mjs writes; AGENTQ_HOME overrides it). It is a rebuildable
// view, so its absence is normal and never fatal - the doctor degrades to whatever
// roots the caller already scanned.
function indexPath() {
    return join(process.env.AGENTQ_HOME || join(homedir(), '.codai', 'coord'), 'trackers', 'index.json');
}

function normaliseIndexLedger(l) {
    return {
        id: l.id,
        kind: l.kind,
        path: l.path,
        records: Number(l.records) || 0,
        items: Array.isArray(l.items) ? l.items.length : Number(l.items) || 0,
        findings: Array.isArray(l.findings) ? l.findings : [],
    };
}

/**
 * Read the cross-repo index and merge the `ledgers` array each repo entry carries.
 * Absent or unreadable index -> an empty report with `missing: true`, never a throw.
 * @returns {{repos: Array<object>, totals: object, missing?: boolean}}
 */
export function readIndex() {
    const file = indexPath();
    if (!existsSync(file)) return { repos: [], totals: { ledgers: 0, records: 0, items: 0, findings: 0 }, missing: true };
    let index;
    try {
        index = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return { repos: [], totals: { ledgers: 0, records: 0, items: 0, findings: 0 }, missing: true };
    }
    const repos = [];
    for (const r of index.repos || []) {
        if (!Array.isArray(r.ledgers)) continue; // a repo entry with no ledgers has nothing to merge
        const ledgers = r.ledgers.map(normaliseIndexLedger);
        repos.push({ repo: r.repo || basename(r.root || ''), root: r.root, ledgers, totals: totalsFor(ledgers) });
    }
    return { repos, totals: totalsFor(repos.flatMap((r) => r.ledgers)) };
}

// ---------------------------------------------------------------- reporting
// Accept a single repo report, a fleet array, or a readIndex() result, and hand
// back a flat list of repos. One entry point means renderDoctor and
// doctorExitCode can never disagree about what the report is.
function toRepoList(report) {
    if (!report) return [];
    if (Array.isArray(report)) return report;
    if (Array.isArray(report.repos)) return report.repos;
    return [report];
}

function aggregate(repos) {
    return repos.reduce(
        (acc, r) => {
            acc.ledgers += (r.totals && r.totals.ledgers) || (r.ledgers || []).length;
            acc.findings += (r.totals && r.totals.findings) || (r.ledgers || []).reduce((n, l) => n + (l.findings || []).length, 0);
            return acc;
        },
        { ledgers: 0, findings: 0 },
    );
}

/**
 * Render a doctor report as a string. ASCII by default; `md: true` switches the
 * section markers to Markdown. Every finding is printed - a summary count with the
 * details hidden is exactly the report that lets a stale view survive.
 * @param {object|Array} report
 * @param {{md?: boolean}} [opts]
 * @returns {string}
 */
export function renderDoctor(report, { md = false } = {}) {
    const repos = toRepoList(report);
    const totals = aggregate(repos);
    const lines = [];
    lines.push(md ? '# Codwen ledger doctor' : 'codwen-doctor');
    lines.push(`  ${totals.ledgers} ledger(s) in ${repos.length} repo(s), ${totals.findings} finding(s)`);
    for (const r of repos) {
        lines.push('');
        lines.push(md ? `## ${r.repo}` : `repo ${r.repo}${r.root ? ` (${r.root})` : ''}`);
        const ledgers = r.ledgers || [];
        if (ledgers.length === 0) {
            lines.push('  no ledgers');
            continue;
        }
        for (const l of ledgers) {
            const findings = l.findings || [];
            lines.push(`  ledger ${l.id} [${l.kind}] ${l.path}`);
            lines.push(`    records ${l.records}, items ${l.items}, findings ${findings.length}`);
            for (const f of findings) lines.push(`    - [${f.kind}] ${f.ref}: ${f.detail}`);
        }
    }
    return lines.join('\n');
}

/**
 * Exit code = the number of findings across the whole report, capped at 255 so a
 * process.exit can carry it. Zero means every ledger folded clean.
 * @param {object|Array} report
 * @returns {number}
 */
export function doctorExitCode(report) {
    const repos = toRepoList(report);
    let n = 0;
    for (const r of repos) {
        if (r.totals && typeof r.totals.findings === 'number') n += r.totals.findings;
        else for (const l of r.ledgers || []) n += (l.findings || []).length;
    }
    return Math.min(n, 255);
}
