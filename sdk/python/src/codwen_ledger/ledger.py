# codwen_ledger.ledger - read the Codwen ledger, the append-only git-native
# record log agents use for trackers, handoffs and memory notes.
#
# This is a READER. It matches the engine in E:\gh\standard\src\ledger.mjs
# exactly: same record shape, same fold, same "a malformed line is a finding,
# never an exception" rule. Pure stdlib, no runtime dependencies.
#
# Invariants mirrored from the engine:
#   - records are v, id, ts, by, op, key, set, note, hash (plus why, paths, commit)
#   - ids are ULIDs; sorting by id is sorting by creation time
#   - the fold dedupes by id, then applies ops in id order (last writer wins)
#   - a bad line becomes a finding; a reader never raises on it
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

__all__ = [
    "STATUS",
    "OPS",
    "KINDS",
    "LEDGER_VERSION",
    "REGISTRY_PATH",
    "LEDGER_EXT",
    "Finding",
    "LedgerRecord",
    "LedgerItem",
    "FoldedResult",
    "is_ulid",
    "parse_ledger",
    "parse_line",
    "fold",
    "read_ledger_file",
    "read_registry",
    "find_ledger",
    "ledger_file",
    "load_items",
]

LEDGER_VERSION = 1
REGISTRY_PATH = ".agentq/ledgers.json"
LEDGER_EXT = ".ledger.jsonl"

# The status vocabulary spec/tracker.schema.json declares.
STATUS = ["todo", "in-progress", "blocked", "review", "done", "dropped", "deferred"]
OPS = ["add", "set", "note", "close", "reopen", "drop", "claim", "release", "delete"]
KINDS = ["tracker", "handoff", "memory", "lesson"]

# Crockford base32 ULID: first char 0-7, then 25 chars from a 32-char alphabet
# that excludes I, L, O, U.
_ULID_RE = re.compile(r"^[0-7][0-9A-HJKMNP-TV-Z]{25}$")

# Fields mergeFields writes directly onto the item rather than into item.fields.
_DIRECT_FIELDS = (
    "title",
    "group",
    "status",
    "owner",
    "priority",
    "evidence",
    "category",
    "decision",
    "commit",
)


def is_ulid(s: Any) -> bool:
    return isinstance(s, str) and bool(_ULID_RE.match(s))


@dataclass(slots=True)
class Finding:
    """A problem found while reading or folding. Never raised, always reported."""

    kind: str
    ref: str = ""
    detail: str = ""

    def to_dict(self) -> dict[str, str]:
        return {"kind": self.kind, "ref": self.ref, "detail": self.detail}


@dataclass(slots=True)
class LedgerRecord:
    """One line of the ledger. `set` is renamed `set_` (a Python builtin)."""

    v: int
    id: str
    ts: str
    by: str | None
    op: str
    key: str
    set_: dict[str, Any] = field(default_factory=dict)
    note: str | None = None
    hash: str | None = None
    why: str | None = None
    paths: list[str] = field(default_factory=list)
    commit: str | None = None

    @classmethod
    def from_obj(cls, obj: dict[str, Any]) -> "LedgerRecord":
        return cls(
            v=obj.get("v", LEDGER_VERSION),
            id=obj["id"],
            ts=obj.get("ts", ""),
            by=obj.get("by"),
            op=obj["op"],
            key=obj["key"],
            set_=obj.get("set") or {},
            note=obj.get("note"),
            hash=obj.get("hash"),
            why=obj.get("why"),
            paths=list(obj.get("paths") or []),
            commit=obj.get("commit"),
        )


@dataclass(slots=True)
class LedgerItem:
    """The folded state of one key."""

    key: str
    status: str = "todo"
    notes: str = ""
    paths: list[str] = field(default_factory=list)
    deps: list[str] = field(default_factory=list)
    fields: dict[str, Any] = field(default_factory=dict)
    created: str = ""
    updated: str = ""
    deleted: bool = False
    # directly-merged optional fields
    title: str | None = None
    group: str | None = None
    owner: str | None = None
    priority: str | None = None
    evidence: str | None = None
    category: str | None = None
    decision: str | None = None
    commit: str | None = None

    def get(self, name: str, default: Any = None) -> Any:
        """Field lookup that mirrors the engine's `it[field]` accessor."""
        if hasattr(self, name):
            return getattr(self, name)
        return self.fields.get(name, default)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "key": self.key,
            "status": self.status,
            "paths": self.paths,
            "deps": self.deps,
            "notes": self.notes,
            "fields": self.fields,
            "created": self.created,
            "updated": self.updated,
        }
        for name in _DIRECT_FIELDS:
            val = getattr(self, name if name != "owner" else "owner", None)
            if val is not None:
                out[name] = val
        return out


@dataclass(slots=True)
class FoldedResult:
    items: list[LedgerItem]
    by_key: dict[str, LedgerItem]
    findings: list[Finding]


# ---------------------------------------------------------------- parse
def parse_line(line: str, no: int) -> LedgerRecord | Finding | None:
    """Parse one line. Blank -> None. Bad -> Finding. Good -> LedgerRecord."""
    trimmed = line.strip()
    if not trimmed:
        return None
    try:
        obj = json.loads(trimmed)
    except (json.JSONDecodeError, ValueError) as exc:
        return Finding("malformed", f"line {no}", str(exc))
    if not isinstance(obj, dict):
        return Finding("malformed", f"line {no}", "not an object")
    if not is_ulid(obj.get("id")):
        return Finding("malformed", f"line {no}", "missing or bad ULID id")
    if obj.get("op") not in OPS:
        return Finding("malformed", f"line {no}", f"unknown op '{obj.get('op')}'")
    if not obj.get("key"):
        return Finding("malformed", f"line {no}", "no key")
    return LedgerRecord.from_obj(obj)


def parse_ledger(text: str) -> tuple[list[LedgerRecord], list[Finding]]:
    """Read ledger text into (records, findings).

    Dedupes by record id: a repeated id is a duplicate-id finding and is skipped.
    A malformed line is a finding, never an exception.
    """
    records: list[LedgerRecord] = []
    findings: list[Finding] = []
    seen: set[str] = set()
    for i, line in enumerate(text.split("\n")):
        parsed = parse_line(line, i + 1)
        if parsed is None:
            continue
        if isinstance(parsed, Finding):
            findings.append(parsed)
            continue
        if parsed.id in seen:
            findings.append(
                Finding("duplicate-id", parsed.id, "record id appears more than once")
            )
            continue
        seen.add(parsed.id)
        records.append(parsed)
    return records, findings


def read_ledger_file(path: str | Path) -> tuple[list[LedgerRecord], list[Finding]]:
    """Read a `*.ledger.jsonl` file into (records, findings).

    A missing file is a single `missing` finding, not an error.
    """
    p = Path(path)
    if not p.exists():
        return [], [Finding("missing", str(p), "ledger file does not exist")]
    text = p.read_text(encoding="utf-8")
    return parse_ledger(text)


# ---------------------------------------------------------------- fold
def _merge_fields(item: LedgerItem, set_: dict[str, Any] | None, skip: Iterable[str] = ()) -> None:
    if not set_:
        return
    skip_set = set(skip)
    for k, v in set_.items():
        if k in skip_set:
            continue
        if k in ("paths", "deps"):
            setattr(item, k, list(v) if isinstance(v, list) else [v])
        elif k in _DIRECT_FIELDS:
            setattr(item, k, v)
        else:
            item.fields[k] = v


def _by_group_then_key(a: LedgerItem, b: LedgerItem) -> tuple[str, str]:
    return (a.group or "", a.key)


def fold(records: Iterable[LedgerRecord]) -> FoldedResult:
    """Derive state from a set of records. Pure: same log in, same state out."""
    findings: list[Finding] = []
    by_key: dict[str, LedgerItem] = {}

    # dedupe by id (defensive: parse_ledger already does, but fold must be pure)
    unique: list[LedgerRecord] = []
    seen: set[str] = set()
    for rec in records:
        if rec.id in seen:
            continue
        seen.add(rec.id)
        unique.append(rec)

    for rec in sorted(unique, key=lambda r: r.id):
        item = by_key.get(rec.key)
        if item is None:
            item = LedgerItem(
                key=rec.key,
                status="todo",
                created=rec.ts,
                updated=rec.ts,
            )
            by_key[rec.key] = item

        op = rec.op
        if op in ("add", "set"):
            _merge_fields(item, rec.set_)
        elif op == "note":
            item.notes = f"{item.notes}\n{rec.note}" if item.notes else (rec.note or "")
        elif op == "close":
            item.status = "done"
            _merge_fields(item, rec.set_)
        elif op == "reopen":
            item.status = "todo"
        elif op == "drop":
            item.status = "dropped"
        elif op == "claim":
            item.owner = (rec.set_.get("owner") if rec.set_ else None) or rec.by
            item.status = (rec.set_.get("status") if rec.set_ else None) or "in-progress"
            _merge_fields(item, rec.set_, skip=("owner", "status"))
        elif op == "release":
            item.owner = (rec.set_.get("owner") if rec.set_ else None) or ""
            item.status = (rec.set_.get("status") if rec.set_ else None) or "todo"
            _merge_fields(item, rec.set_, skip=("owner", "status"))
        elif op == "delete":
            item.deleted = True
        else:
            findings.append(Finding("unknown-op", rec.key, op))
            continue

        if rec.ts > item.updated:
            item.updated = rec.ts

    for item in by_key.values():
        if item.status not in STATUS:
            findings.append(Finding("unknown-status", item.key, item.status))
        for dep in item.deps or []:
            d = by_key.get(dep)
            if d is None or d.status not in ("done", "dropped"):
                # fail-closed: an unresolvable dep reads as OPEN, never finished
                findings.append(Finding("open-dep", item.key, dep))

    items = sorted(
        (it for it in by_key.values() if not it.deleted),
        key=lambda it: _by_group_then_key(it, it),
    )
    return FoldedResult(items=items, by_key=by_key, findings=findings)


# ---------------------------------------------------------------- registry
def read_registry(root: str | Path) -> dict[str, Any]:
    """Read `.agentq/ledgers.json` under root. A missing registry is not an error."""
    file = Path(root) / REGISTRY_PATH
    if not file.exists():
        return {"version": 1, "ledgers": [], "__missing": True}
    reg = json.loads(file.read_text(encoding="utf-8"))
    if not isinstance(reg.get("ledgers"), list):
        reg["ledgers"] = []
    return reg


def find_ledger(reg: dict[str, Any], id_or_kind: str | None = None) -> dict[str, Any] | None:
    """Find a ledger by id or kind. With no arg, only a single-ledger registry resolves."""
    ledgers = reg.get("ledgers") or []
    if not id_or_kind:
        return ledgers[0] if len(ledgers) == 1 else None
    for led in ledgers:
        if led.get("id") == id_or_kind or led.get("kind") == id_or_kind:
            return led
    return None


def ledger_file(root: str | Path, ledger: dict[str, Any]) -> Path:
    """Absolute path to a ledger's file."""
    path = ledger.get("path", "")
    p = Path(path)
    return p if p.is_absolute() else Path(root) / p


# ---------------------------------------------------------------- high level
def load_items(root: str | Path, ledger_id: str | None = None) -> list[LedgerItem]:
    """Read a registry under root, resolve one ledger, fold it and return items.

    A missing registry, missing ledger or bad lines yield an empty list plus
    findings available from the lower-level functions; this helper returns only
    the folded items.
    """
    reg = read_registry(root)
    ledger = find_ledger(reg, ledger_id)
    if ledger is None:
        return []
    records, _ = read_ledger_file(ledger_file(root, ledger))
    return fold(records).items
