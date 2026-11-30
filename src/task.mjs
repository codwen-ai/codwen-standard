// task.mjs - a claimable work queue on top of the Codwen ledger.
//
// Why it exists: several agents must self-assign work with NO lock and NO
// database. A task IS a ledger item (key like 'T1'); a CLAIM is one more
// append-only record. The fold already applies `claim` (last writer wins by
// ULID, so the newest claim owns the item). This module builds lease semantics
// ON TOP of that record: a claim is valid only while FRESH, and freshness is
// judged by reading the claim records for the key - never by a lock.
//
// A CLAIM record:
//   { op:'claim', key:'T1', by:'<agent>',
//     set:{ owner:'<agent>', status:'in-progress' },
//     extra:{ claimId:<ULID>, ttlMs:<ms> } }
//
// A claim is EXPIRED when (now - newest claim's ts) > ttlMs. Expiry is derived,
// so two agents reading the same log agree: the loser of a race simply sees a
// fresh claim and is refused. No lock, no queue, no server.
//
// Pure ESM, no dependencies beyond the ledger engine.
import {
    readLedger,
    fold,
    ledgerFile,
    appendRecord,
    makeRecord,
    contentHash,
    ulid,
} from './ledger.mjs';

export const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes

const OPEN = ['todo']; // a status that is free to claim outright
const SATISFIED = ['done', 'dropped']; // a dep in one of these is not open

// Build the one claim record. Its hash covers the claimId, so the append-only
// idempotency guard never eats a genuine re-claim after a TTL expiry.
function claimRecord(key, by, ttlMs, when = Date.now()) {
    const claimId = ulid(when);
    const rec = makeRecord({ op: 'claim', key, by, set: { owner: by, status: 'in-progress' }, when });
    rec.extra = { claimId, ttlMs };
    rec.hash = contentHash([rec.op, rec.key, rec.set || null, rec.note || null, claimId]);
    return rec;
}

// The newest claim record for a key, by ULID (which sorts by creation time).
function newestClaim(records, key) {
    let best = null;
    for (const r of records) {
        if (r.op !== 'claim' || r.key !== key) continue;
        if (!best || r.id > best.id) best = r;
    }
    return best;
}

// Is the current claim for an item expired? Uses the claim's OWN ttlMs when it
// recorded one, falling back to the caller's ttlMs.
function claimExpired(records, key, now, ttlMs) {
    const newest = newestClaim(records, key);
    if (!newest) return false;
    const t = Date.parse(newest.ts) || 0;
    const ttl = (newest.extra && newest.extra.ttlMs) || ttlMs;
    return now - t > ttl;
}

// An item is free when it is todo (or an expired in-progress claim) and every
// dependency resolves to a satisfied status. A missing dep is OPEN (fail-closed).
function depOpen(item, byKey) {
    for (const d of item.deps || []) {
        const dep = byKey.get(d);
        if (!dep || !SATISFIED.includes(dep.status)) return true;
    }
    return false;
}

function isFree(item, byKey, records, now, ttlMs) {
    if (depOpen(item, byKey)) return false;
    if (OPEN.includes(item.status)) return true;
    if (item.status === 'in-progress' && item.owner) return claimExpired(records, item.key, now, ttlMs);
    return false;
}

function load(root, ledger) {
    const file = ledgerFile(root, ledger);
    const { records } = readLedger(file);
    return { file, records, ...fold(records) };
}

// Claim ONE task. Appends a claim only when the current owner is empty or the
// existing claim has expired. Returns { claimed, reason } - an error is a reason
// string, never a throw.
export function claimTask(root, ledger, key, { by = 'agent', ttlMs = DEFAULT_TTL_MS } = {}) {
    const { records, byKey } = load(root, ledger);
    const item = byKey.get(key);
    if (!item) return { claimed: false, reason: `unknown task '${key}'` };
    if (SATISFIED.includes(item.status)) return { claimed: false, reason: `task '${key}' is ${item.status}` };
    const now = Date.now();
    const owner = item.owner || '';
    if (owner && !claimExpired(records, key, now, ttlMs)) {
        return { claimed: false, reason: `already owned by '${owner}'` };
    }
    const rec = claimRecord(key, by, ttlMs, now);
    const res = appendRecord(root, ledger, rec);
    return { claimed: true, reason: res.skipped ? 'no-op (identical claim)' : 'claimed', claimId: rec.extra.claimId };
}

// Claim and return the FIRST free task (todo or expired-claimed, no open dep),
// or null when nothing is free.
export function nextTask(root, ledger, { by = 'agent', ttlMs = DEFAULT_TTL_MS } = {}) {
    const { items, records, byKey } = load(root, ledger);
    const now = Date.now();
    for (const it of items) {
        if (!isFree(it, byKey, records, now, ttlMs)) continue;
        const res = claimTask(root, ledger, it.key, { by, ttlMs });
        if (res.claimed) return fold(readLedger(ledgerFile(root, ledger)).records).byKey.get(it.key) || it;
    }
    return null;
}

// Give a task back: clears the owner and returns it to todo.
export function releaseTask(root, ledger, key, { by = 'agent' } = {}) {
    const rec = makeRecord({ op: 'release', key, by, set: { status: 'todo', owner: '' } });
    const res = appendRecord(root, ledger, rec);
    return { released: true, skipped: !!res.skipped };
}

// Mark a task blocked, recording why. A blocked task is not handed out.
export function blockTask(root, ledger, key, reason, { by = 'agent' } = {}) {
    const rec = makeRecord({ op: 'set', key, by, set: { status: 'blocked' }, why: reason });
    const res = appendRecord(root, ledger, rec);
    return { blocked: true, key, reason, skipped: !!res.skipped };
}

// Close a task as done, with evidence, and clear its owner so it is never
// claimed or handed out again.
export function doneTask(root, ledger, key, evidence, { by = 'agent' } = {}) {
    const rec = makeRecord({ op: 'close', key, by, set: { status: 'done', evidence, owner: '' }, why: evidence });
    const res = appendRecord(root, ledger, rec);
    return { done: true, key, skipped: !!res.skipped };
}

// A whole-ledger snapshot: counts per state plus how many live claims are stale.
export function taskState(root, ledger) {
    const { items, records } = load(root, ledger);
    const now = Date.now();
    const state = { todo: 0, claimed: 0, blocked: 0, done: 0, staleClaims: 0 };
    for (const it of items) {
        if (it.status === 'todo') state.todo++;
        else if (it.status === 'blocked') state.blocked++;
        else if (it.status === 'done') state.done++;
        if (it.status === 'in-progress' && it.owner) {
            state.claimed++;
            if (claimExpired(records, it.key, now, DEFAULT_TTL_MS)) state.staleClaims++;
        }
    }
    return state;
}
