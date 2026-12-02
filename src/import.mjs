// import.mjs - one-shot import of the EXISTING tracker rows (CSV/Markdown) into a
// ledger, so a repo that just adopted the ledger starts with its real history
// instead of an empty log.
//
// It reads the repo's committed `.agentq/trackers.json` (the OLD registry that
// says how each native file is read: file, format, columns, status map) and turns
// every row into one `add` record keyed by the row's id. It is idempotent: a key
// already in the ledger is skipped, so re-running imports nothing twice.
//
// Self-contained (no dependency on agentq): a small CSV reader and a GFM pipe-table
// reader, both byte-safe and tolerant.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { STATUS, makeRecord, readLedger, fold, ledgerFile, appendRecord, writeViewFiles } from './ledger.mjs';

const TRACKERS_REGISTRY = '.agentq/trackers.json';

// ---- CSV ---------------------------------------------------------------------
export function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    const s = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c === '"') {
                if (s[i + 1] === '"') {
                    cell += '"';
                    i++;
                } else quoted = false;
            } else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') {
            row.push(cell);
            cell = '';
        } else if (c === '\n') {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = '';
        } else if (c !== '\r') cell += c;
    }
    if (cell !== '' || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

// ---- Markdown GFM pipe tables ------------------------------------------------
// Every table whose header carries a mapped id column is a tracker; the nearest
// preceding '#'-heading is the row's group.
export function parseMdTables(text) {
    const lines = text.split('\n');
    const tables = [];
    let group = '';
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith('#')) {
            group = line.replace(/^#+\s*/, '').trim();
            continue;
        }
        if (!line.startsWith('|') || !line.endsWith('|')) continue;
        if (!(lines[i + 1] || '').trim().match(/^\|[\s:|-]+\|$/)) continue;
        const cells = (l) =>
            l
                .trim()
                .replace(/^\||\|$/g, '')
                .split('|')
                .map((c) => c.trim().replace(/\\\|/g, '|'));
        const header = cells(line);
        const rows = [];
        let j = i + 2;
        for (; j < lines.length; j++) {
            const rl = lines[j].trim();
            if (!rl.startsWith('|') || !rl.endsWith('|')) break;
            rows.push(cells(rl));
        }
        tables.push({ header, rows, group });
        i = j - 1;
    }
    return tables;
}

// ---- registry mapping --------------------------------------------------------
function fieldOf(entry, header) {
    for (const [field, names] of Object.entries(entry.columns || {})) {
        for (const n of Array.isArray(names) ? names : [names]) if (n.toLowerCase() === header.toLowerCase()) return field;
    }
    return null;
}

// A legacy tracker cell often carries a qualifier after the status ("done
// (env-gated, needs console setup)", "done; PDF deferred"). Copying that cell
// verbatim writes a status the fold rejects with an `unknown-status` finding, so
// the leading token is canonicalised to the known status and the WHOLE cell is
// kept as a note. A cell that does NOT start with a known status is left as
// authored, so a genuinely unmapped value stays visible instead of being guessed.
function statusValue(entry, raw) {
    if (raw === undefined || raw === null) return undefined;
    const cell = String(raw).trim();
    const map = entry.status && entry.status.map ? entry.status.map : {};
    if (map[cell] !== undefined) return { status: map[cell] };
    if (STATUS.includes(cell)) return { status: cell };
    const m = /^([a-z][a-z-]*)\s*[(:;,\u2013\u2014-]\s*(.+)$/i.exec(cell);
    if (m && STATUS.includes(m[1].toLowerCase())) {
        return { status: m[1].toLowerCase(), note: `legacy status qualifier: ${cell}` };
    }
    return { status: cell };
}

function rowsToRecords(entry, rows) {
    const records = [];
    const findings = [];
    for (const row of rows) {
        // Every row is `{ header: string[], cells: string[] }` (CSV slice or MD row).
        const cells = {};
        row.header.forEach((h, k) => (cells[h] = row.cells?.[k] ?? ''));
        const idHeader = Object.keys(entry.columns || {}).find((f) => f === 'id');
        const idName = idHeader ? (Array.isArray(entry.columns.id) ? entry.columns.id : [entry.columns.id]).find((n) => n in cells) : null;
        const key = idName ? String(cells[idName] || '').trim() : '';
        if (!key) continue; // a row with no id is not importable - never invent one
        const set = {};
        for (const [field, names] of Object.entries(entry.columns || {})) {
            if (field === 'id' || field === 'status') continue;
            const nm = (Array.isArray(names) ? names : [names]).find((n) => n in cells);
            if (nm && String(cells[nm]).trim()) set[field === 'title' ? 'title' : field] = String(cells[nm]).trim();
        }
        const statusNames = entry.columns && entry.columns.status ? (Array.isArray(entry.columns.status) ? entry.columns.status : [entry.columns.status]) : [];
        const sName = statusNames.find((n) => n in cells);
        let note;
        if (sName) {
            const sv = statusValue(entry, String(cells[sName]).trim());
            if (sv && sv.status) set.status = sv.status;
            if (sv && sv.note) note = sv.note;
        }
        if (row.group && !set.group) set.group = row.group;
        records.push(note ? { key, set, note } : { key, set });
    }
    return { records, findings };
}

// ---- plan + apply ------------------------------------------------------------
export function planImport(root, ledger) {
    const regPath = join(root, TRACKERS_REGISTRY);
    if (!existsSync(regPath)) return { records: [], skipped: 0, trackers: [], reason: `no ${TRACKERS_REGISTRY}` };
    const reg = JSON.parse(readFileSync(regPath, 'utf8'));
    const existing = new Set(fold(readLedger(ledgerFile(root, ledger)).records).items.map((i) => i.key));
    // Pass 1: parse every tracker and count how many source rows carry each raw key.
    // A key that occurs in more than one tracker would otherwise collide in the
    // single ledger (codai declares 40 trackers and 21 colliding keys: E3, G1, M1,
    // ...), silently dropping a row and pointing a later `set --id` at ANOTHER
    // tracker's item.
    const parsed = [];
    const rawCount = new Map();
    for (const entry of reg.trackers || []) {
        const file = join(root, entry.file);
        if (!existsSync(file)) {
            parsed.push({ entry, file: entry.file, rows: 0, records: null });
            continue;
        }
        const text = readFileSync(file, 'utf8');
        let rows;
        if (entry.format === 'md') {
            const tables = parseMdTables(text);
            rows = [];
            for (const t of tables) {
                const idHeader = Object.keys(entry.columns || {}).find((f) => f === 'id');
                const idNames = idHeader ? (Array.isArray(entry.columns.id) ? entry.columns.id : [entry.columns.id]) : [];
                const idName = idNames.find((n) => t.header.some((h) => h.toLowerCase() === n.toLowerCase()));
                if (!idName) continue; // this table is not a tracker table
                const hdr = t.header;
                for (const r of t.rows) rows.push({ header: hdr, cells: r, group: t.group });
            }
        } else {
            const csv = parseCsv(text);
            if (!csv.length) rows = [];
            else {
                const header = csv[0];
                rows = csv.slice(1).map((r) => ({ header, cells: r }));
            }
        }
        const built = rowsToRecords(entry, rows).records;
        for (const r of built) rawCount.set(r.key, (rawCount.get(r.key) || 0) + 1);
        parsed.push({ entry, file: entry.file, rows: rows.length, records: built });
    }

    // Pass 2: a colliding key is qualified with its tracker id (`<tracker>:<row>`)
    // so every row keeps its own identity; a key unique across the registry is left
    // exactly as it was, so an already-onboarded repo sees no churn.
    const seen = new Set();
    const records = [];
    let skipped = 0;
    const trackers = [];
    for (const { entry, file, rows, records: built } of parsed) {
        if (!built) {
            trackers.push({ id: entry.id, file, rows: 0, imported: 0, note: 'file absent' });
            continue;
        }
        let imported = 0;
        for (const r of built) {
            const key = (rawCount.get(r.key) || 0) > 1 ? `${entry.id}:${r.key}` : r.key;
            if (existing.has(key) || seen.has(key)) {
                skipped++;
                continue;
            }
            seen.add(key);
            records.push({ key, set: r.set, note: r.note, from: entry.id });
            imported++;
        }
        trackers.push({ id: entry.id, file, rows, imported });
    }
    return { records, skipped, trackers };
}

export function applyImport(root, ledger, { by = 'codwen-import', dryRun = false } = {}) {
    const plan = planImport(root, ledger);
    if (dryRun) return { ...plan, applied: 0, dryRun: true };
    let applied = 0;
    for (const r of plan.records) {
        const res = appendRecord(root, ledger, makeRecord({ op: 'add', key: r.key, set: r.set, by }));
        if (res.skipped) continue;
        applied++;
        // A canonicalised status keeps its original cell as a note, so the
        // qualifier is not lost when the free-text status is replaced.
        if (r.note) appendRecord(root, ledger, makeRecord({ op: 'note', key: r.key, note: r.note, by }));
    }
    if (applied) writeViewFiles(root, ledger, fold(readLedger(ledgerFile(root, ledger)).records).items);
    return { ...plan, applied };
}
