// compact.mjs - fold an append-only Codwen ledger into ONE reversible snapshot.
//
// A `*.ledger.jsonl` grows forever: every change is a new line and no line is
// ever rewritten. `compact` keeps the append-only contract while bounding the
// file. It folds the log to its current state and writes a NEW file made of
//   1. one `snapshot` line carrying the folded items, then
//   2. the last `keepLastN` raw records, verbatim, then
//   3. the regenerated views.
//
// The snapshot is REVERSIBLE without touching the engine: `expandSnapshots`
// pre-expands a snapshot line back into ordinary records (per item one `add`,
// plus a `note` and a `set` carrying the injected created/updated timestamps),
// so `fold(expandSnapshots(read(file)))` is identical to folding the original log.
//
// The engine's `readLedger` reports a `snapshot` line as a malformed finding
// (op `snapshot` is not in OPS), so this module reads lines itself - the same
// parse + dedupe-by-id, extended to keep snapshot lines. Nothing in ledger.mjs
// changes.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fold, ledgerFile, writeViewFiles, ulid, nowIso, contentHash, LEDGER_VERSION } from './ledger.mjs';

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SNAPSHOT_OP = 'snapshot';
const SNAPSHOT_KEY = '__snapshot__';
// fields the fold keeps at the item's top level; everything else lands in `fields`
const TOP_FIELDS = ['title', 'group', 'status', 'owner', 'priority', 'evidence', 'category', 'decision', 'commit'];

function pad32(n, len) {
    let s = '';
    for (let i = len - 1; i >= 0; i--) {
        s = B32[n % 32] + s;
        n = Math.floor(n / 32);
    }
    return s;
}

// ids for expanded records: a zero time part sorts before EVERY real ULID
// (whose time part starts with '01' or more for any date after 1970), so a
// snapshot's state is applied before the tail records that physically follow it.
function synthId(ordinal, itemIdx, slot) {
    return '0'.repeat(10) + pad32(ordinal, 3) + pad32(itemIdx, 6) + pad32(slot, 2) + '0'.repeat(5);
}

function parseRawLine(line) {
    const t = line.trim();
    if (!t) return null;
    let obj;
    try {
        obj = JSON.parse(t);
    } catch {
        return null;
    }
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.id !== 'string' || typeof obj.op !== 'string' || typeof obj.key !== 'string') return null;
    return obj;
}

// Read every record line, including `snapshot` lines the engine drops.
function readRaw(file) {
    if (!existsSync(file)) return [];
    const out = [];
    const seen = new Set();
    for (const line of readFileSync(file, 'utf8').split('\n')) {
        const o = parseRawLine(line);
        if (!o || seen.has(o.id)) continue;
        seen.add(o.id);
        out.push(o);
    }
    return out;
}

function rec(key, id, ts, op, set, note, by) {
    const r = { v: LEDGER_VERSION, id, ts, by, op, key };
    if (set && Object.keys(set).length) r.set = set;
    if (note) r.note = note;
    r.hash = contentHash([op, key, r.set || null, r.note || null]);
    return r;
}

// Turn ONE folded item back into records that fold to exactly that item.
function itemRecords(it, ordinal, itemIdx, by) {
    const set = {};
    for (const k of TOP_FIELDS) if (it[k] !== undefined) set[k] = it[k];
    if (Array.isArray(it.paths)) set.paths = it.paths;
    if (Array.isArray(it.deps)) set.deps = it.deps;
    for (const [k, v] of Object.entries(it.fields || {})) set[k] = v;
    const out = [rec(it.key, synthId(ordinal, itemIdx, 0), it.created, 'add', set, null, by)];
    if (it.notes) out.push(rec(it.key, synthId(ordinal, itemIdx, 1), it.updated, 'note', null, it.notes, by));
    if (it.updated && it.updated !== it.created) out.push(rec(it.key, synthId(ordinal, itemIdx, 2), it.updated, 'set', null, null, by));
    return out;
}

// Pre-expand every `snapshot` record into ordinary per-item records, so the
// engine's unchanged fold reads a compacted file exactly like the original log.
export function expandSnapshots(records) {
    const out = [];
    let ordinal = 0;
    for (const r of records || []) {
        if (r && r.op === SNAPSHOT_OP) {
            const items = r.set && Array.isArray(r.set.items) ? r.set.items : [];
            for (let i = 0; i < items.length; i++) out.push(...itemRecords(items[i], ordinal, i, r.by));
            ordinal++;
        } else if (r) {
            out.push(r);
        }
    }
    return out;
}

function buildSnapshot(items, by) {
    const set = { items };
    const snap = { v: LEDGER_VERSION, id: ulid(), ts: nowIso(), by, op: SNAPSHOT_OP, key: SNAPSHOT_KEY, set };
    snap.hash = contentHash([SNAPSHOT_OP, SNAPSHOT_KEY, set, null]);
    return snap;
}

// Compute what a compaction would write, without touching disk.
export function planCompact(root, ledger, opts = {}) {
    const file = ledgerFile(root, ledger);
    const keepLastN = Math.max(0, Math.floor(Number(opts.keepLastN) || 0));
    const by = opts.by || process.env.CODWEN_BY || 'codwen-compact';
    const raw = readRaw(file);
    const plain = raw.filter((r) => r.op !== SNAPSHOT_OP);
    const tail = keepLastN > 0 ? plain.slice(-keepLastN) : [];
    // fold only the records BEFORE the kept tail, so a kept record is never
    // counted twice (once inside the snapshot and once in the tail)
    const tailIds = new Set(tail.map((r) => r.id));
    const head = raw.filter((r) => !tailIds.has(r.id));
    const folded = fold(expandSnapshots(head)).items;
    const snapshot = buildSnapshot(folded, by);
    const records = [snapshot, ...tail];
    const snapshotBytes = Buffer.byteLength(`${JSON.stringify(snapshot)}\n`, 'utf8');
    return { records, folded, snapshotBytes };
}

// Fold the log into one snapshot + the last `keepLastN` raw records, rewrite the
// file (append-only is preserved: the snapshot is an expansion, not a rewrite of
// the tail), regenerate the views, and report the round-trip.
export function compactLedger(root, ledger, opts = {}) {
    const file = ledgerFile(root, ledger);
    const before = existsSync(file) ? statSync(file).size : 0;
    const plan = planCompact(root, ledger, opts);
    const preRaw = readRaw(file);
    const origFold = fold(expandSnapshots(preRaw)).items;

    mkdirSync(dirname(file), { recursive: true });
    const body = plan.records.map((r) => JSON.stringify(r)).join('\n');
    writeFileSync(file, body ? `${body}\n` : '', 'utf8');
    writeViewFiles(root, ledger, plan.folded);

    const after = existsSync(file) ? statSync(file).size : 0;
    const reread = fold(expandSnapshots(readRaw(file))).items;
    return {
        before,
        after,
        recordsBefore: preRaw.length,
        recordsAfter: plan.records.length,
        equalFolds: isDeepStrictEqual(reread, origFold),
    };
}
