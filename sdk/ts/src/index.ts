// @codwen/ledger - a read-only, dependency-free TypeScript SDK for the Codwen
// ledger (the `*.ledger.jsonl` append-only record log documented in
// `docs/ledger.md` and implemented by `src/ledger.mjs`).
//
// It READS. There is no writer, no lock and no database here: the source of
// truth is the `*.ledger.jsonl` file tracked in git, and the state is derived by
// a deterministic fold that matches the JS engine exactly.
//
// Wire shape of one record (one line of the file):
//   { v, id, ts, by, op, key, set, note, why, paths, commit, hash }
//
// Invariants preserved from the engine:
//   - a malformed line is a FINDING, never a thrown error;
//   - records are deduped by `id` and sorted by `id` (a ULID sorts by time);
//   - ops are applied in order, last writer wins per field;
//   - items are emitted sorted by `group` then `key`, deleted items dropped.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/** Ledger schema version understood by this SDK. */
export const LEDGER_VERSION = 1;
/** Default location of the registry, relative to a repo root. */
export const REGISTRY_PATH = '.agentq/ledgers.json';
/** File extension of a ledger log. */
export const LEDGER_EXT = '.ledger.jsonl';

/** Status vocabulary shared with `spec/tracker.schema.json`. */
export const STATUS = ['todo', 'in-progress', 'blocked', 'review', 'done', 'dropped', 'deferred'] as const;
/** Ops a record may carry. */
export const OPS = ['add', 'set', 'note', 'close', 'reopen', 'drop', 'claim', 'release', 'delete'] as const;
/** Ledger kinds a registry entry may declare. */
export const KINDS = ['tracker', 'handoff', 'memory', 'lesson'] as const;

export type LedgerOp = (typeof OPS)[number];
export type LedgerStatus = (typeof STATUS)[number];

/** A non-fatal problem found while reading or folding a ledger. */
export interface Finding {
  kind: string;
  ref: string;
  detail: string;
}

/** One line of a ledger. `id` and `op`/`key` are required for a valid record. */
export interface LedgerRecord {
  v?: number;
  id: string;
  ts: string;
  by?: string;
  op: string;
  key: string;
  set?: Record<string, unknown>;
  note?: string;
  why?: string;
  paths?: string[];
  commit?: string;
  hash?: string;
}

/** The folded state of one `key`. */
export interface LedgerItem {
  key: string;
  status: string;
  paths: string[];
  deps: string[];
  notes: string;
  fields: Record<string, unknown>;
  created: string;
  updated: string;
  deleted: boolean;
  title?: string;
  group?: string;
  owner?: string;
  priority?: string;
  evidence?: string;
  category?: string;
  decision?: string;
  commit?: string;
}

/** A view (generated CSV/Markdown) declared by a ledger descriptor. */
export interface LedgerView {
  format: string;
  path: string;
}

/** One ledger declared in the registry. */
export interface LedgerDescriptor {
  id: string;
  kind: string;
  path: string;
  views?: LedgerView[];
  columns?: Record<string, string>;
}

/** The parsed `.agentq/ledgers.json` registry. */
export interface LedgerRegistry {
  version: number;
  ledgers: LedgerDescriptor[];
  __missing?: boolean;
}

// ------------------------------------------------------------------- helpers

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const OPS_SET: ReadonlySet<string> = new Set(OPS);
const STATUS_SET: ReadonlySet<string> = new Set(STATUS);
const DESCRIPTIVE_FIELDS = new Set([
  'title',
  'group',
  'status',
  'owner',
  'priority',
  'evidence',
  'category',
  'decision',
  'commit',
]);

/** True for a syntactically valid ULID (Crockford base32, time-ordered). */
export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_RE.test(value);
}

type ParsedLine = LedgerRecord | { __finding: Finding } | null;

function parseLine(line: string, no: number): ParsedLine {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch (e) {
    return { __finding: { kind: 'malformed', ref: `line ${no}`, detail: (e as Error).message } };
  }
  if (!obj || typeof obj !== 'object') {
    return { __finding: { kind: 'malformed', ref: `line ${no}`, detail: 'not an object' } };
  }
  const rec = obj as Partial<LedgerRecord>;
  if (!isUlid(rec.id)) {
    return { __finding: { kind: 'malformed', ref: `line ${no}`, detail: 'missing or bad ULID id' } };
  }
  if (typeof rec.op !== 'string' || !OPS_SET.has(rec.op)) {
    return { __finding: { kind: 'malformed', ref: `line ${no}`, detail: `unknown op '${rec.op}'` } };
  }
  if (!rec.key) {
    return { __finding: { kind: 'malformed', ref: `line ${no}`, detail: 'no key' } };
  }
  return rec as LedgerRecord;
}

// --------------------------------------------------------------------- parse

/**
 * Parse the text of a `*.ledger.jsonl` file into records and findings.
 * Never throws: a torn write or a hand edit becomes a finding.
 */
export function parseLedger(text: string): { records: LedgerRecord[]; findings: Finding[] } {
  const records: LedgerRecord[] = [];
  const findings: Finding[] = [];
  const lines = text.split('\n');
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const r = parseLine(lines[i] ?? '', i + 1);
    if (!r) continue;
    if ('__finding' in r) {
      findings.push(r.__finding);
      continue;
    }
    if (seen.has(r.id)) {
      findings.push({ kind: 'duplicate-id', ref: r.id, detail: 'record id appears more than once' });
      continue;
    }
    seen.add(r.id);
    records.push(r);
  }
  return { records, findings };
}

// ---------------------------------------------------------------------- fold

function mergeFields(it: LedgerItem, set: Record<string, unknown> | undefined, skip: string[] = []): void {
  if (!set) return;
  for (const [k, v] of Object.entries(set)) {
    if (skip.includes(k)) continue;
    if (k === 'paths' || k === 'deps') {
      (it as unknown as Record<string, unknown>)[k] = Array.isArray(v) ? v : [v];
    } else if (DESCRIPTIVE_FIELDS.has(k)) {
      (it as unknown as Record<string, unknown>)[k] = v;
    } else {
      it.fields[k] = v;
    }
  }
}

function byGroupThenKey(a: LedgerItem, b: LedgerItem): number {
  const ga = a.group ?? '';
  const gb = b.group ?? '';
  if (ga < gb) return -1;
  if (ga > gb) return 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * The fold: the one place state is derived. A pure function of the record set,
 * so the same log always yields the same state. Matches `src/ledger.mjs`.
 */
export function fold(records: LedgerRecord[]): {
  items: LedgerItem[];
  byKey: Map<string, LedgerItem>;
  findings: Finding[];
} {
  const findings: Finding[] = [];
  const map = new Map<string, LedgerItem>();
  const sorted = [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const rec of sorted) {
    let it = map.get(rec.key);
    if (!it) {
      it = {
        key: rec.key,
        status: 'todo',
        paths: [],
        deps: [],
        notes: '',
        fields: {},
        created: rec.ts,
        updated: rec.ts,
        deleted: false,
      };
      map.set(rec.key, it);
    }
    switch (rec.op) {
      case 'add':
      case 'set':
        mergeFields(it, rec.set);
        break;
      case 'note':
        it.notes = it.notes ? `${it.notes}\n${rec.note}` : rec.note || '';
        break;
      case 'close':
        it.status = 'done';
        mergeFields(it, rec.set);
        break;
      case 'reopen':
        it.status = 'todo';
        break;
      case 'drop':
        it.status = 'dropped';
        break;
      case 'claim':
        it.owner = (rec.set && (rec.set.owner as string)) || rec.by;
        it.status = (rec.set && (rec.set.status as string)) || 'in-progress';
        mergeFields(it, rec.set, ['owner', 'status']);
        break;
      case 'release':
        it.owner = (rec.set && (rec.set.owner as string)) || '';
        it.status = (rec.set && (rec.set.status as string)) || 'todo';
        mergeFields(it, rec.set, ['owner', 'status']);
        break;
      case 'delete':
        it.deleted = true;
        break;
      default:
        findings.push({ kind: 'unknown-op', ref: rec.key, detail: rec.op });
    }
    it.updated = rec.ts > it.updated ? rec.ts : it.updated;
  }
  for (const it of map.values()) {
    if (!STATUS_SET.has(it.status)) {
      findings.push({ kind: 'unknown-status', ref: it.key, detail: it.status });
    }
    for (const dep of it.deps || []) {
      const d = map.get(dep);
      if (!d || !['done', 'dropped'].includes(d.status)) {
        // fail-closed: a dep we cannot resolve reads as OPEN, never as finished
        findings.push({ kind: 'open-dep', ref: it.key, detail: dep });
      }
    }
  }
  const items = [...map.values()].sort(byGroupThenKey).filter((x) => !x.deleted);
  return { items, byKey: map, findings };
}

// ---------------------------------------------------------------------- read

/** Read and parse a ledger file. A missing file is a finding, not an error. */
export async function readLedgerFile(
  path: string,
): Promise<{ records: LedgerRecord[]; findings: Finding[] }> {
  if (!existsSync(path)) {
    return { records: [], findings: [{ kind: 'missing', ref: path, detail: 'ledger file does not exist' }] };
  }
  const text = await readFile(path, 'utf8');
  return parseLedger(text);
}

/** Load `.agentq/ledgers.json` from a repo root. A missing registry is flagged. */
export async function readRegistry(root: string): Promise<LedgerRegistry> {
  const file = join(root, REGISTRY_PATH);
  if (!existsSync(file)) {
    return { version: 1, ledgers: [], __missing: true };
  }
  const reg = JSON.parse(await readFile(file, 'utf8')) as LedgerRegistry;
  if (!Array.isArray(reg.ledgers)) reg.ledgers = [];
  return reg;
}

/** Find a ledger in the registry by id or kind; a single-entry registry needs no argument. */
export function findLedger(reg: LedgerRegistry, idOrKind?: string): LedgerDescriptor | null {
  if (!idOrKind) return reg.ledgers.length === 1 ? reg.ledgers[0] ?? null : null;
  return reg.ledgers.find((l) => l.id === idOrKind || l.kind === idOrKind) ?? null;
}

/** Resolve a ledger descriptor's path against a repo root. */
export function ledgerFile(root: string, ledger: LedgerDescriptor): string {
  return isAbsolute(ledger.path) ? ledger.path : join(root, ledger.path);
}

/**
 * Resolve the registry, read the ledger, fold it, and return the live items.
 * Throws only when the ledger cannot be resolved at all (no registry, or an
 * ambiguous/absent id); read problems come back as a non-thrown `findings` array.
 */
export async function loadItems(root: string, ledgerId?: string): Promise<LedgerItem[]> {
  const result = await loadLedger(root, ledgerId);
  return result.items;
}

/**
 * The richer form of {@link loadItems}: the folded items plus every finding the
 * read and the fold produced, so a caller can report a torn line rather than
 * silently ignore it.
 */
export async function loadLedger(
  root: string,
  ledgerId?: string,
): Promise<{ items: LedgerItem[]; byKey: Map<string, LedgerItem>; findings: Finding[]; ledger: LedgerDescriptor }> {
  const reg = await readRegistry(root);
  const ledger = findLedger(reg, ledgerId);
  if (!ledger) {
    const reason = reg.__missing
      ? `no registry at ${REGISTRY_PATH}`
      : ledgerId
        ? `no ledger matching '${ledgerId}'`
        : 'registry has more than one ledger - name one with ledgerId';
    throw new Error(`cannot resolve ledger: ${reason}`);
  }
  const { records, findings: readFindings } = await readLedgerFile(ledgerFile(root, ledger));
  const { items, byKey, findings: foldFindings } = fold(records);
  return { items, byKey, findings: [...readFindings, ...foldFindings], ledger };
}
