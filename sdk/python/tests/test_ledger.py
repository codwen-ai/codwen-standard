# Tests for codwen_ledger: the fold, malformed-line findings, load_items and dedupe.
# pytest-style (a plain function named test_*), and also runnable by importing the
# module directly and calling the functions. ASCII only.
from __future__ import annotations

import json
import tempfile
from pathlib import Path

from codwen_ledger import (
    Finding,
    fold,
    load_items,
    parse_ledger,
)

# Two valid ULIDs, lexicographically ordered (A < B so A is "earlier").
ID_A = "01JQ8Z3M5W7T0P2QD8N6R4VAHB"
ID_B = "01JQ8Z3M5W7T0P2QD8N6R4VCHC"


def _rec(rid: str, op: str, key: str, set_=None, note=None, ts="2026-11-30T00:00:00.000Z"):
    obj = {"v": 1, "id": rid, "ts": ts, "by": "test", "op": op, "key": key}
    if set_:
        obj["set"] = set_
    if note:
        obj["note"] = note
    return json.dumps(obj)


def test_fold_is_order_independent_and_last_writer_wins():
    # One key, two records: 'add' then 'set' of the same field. Last writer wins.
    r_add = _rec(ID_A, "add", "BC-1", {"status": "todo", "title": "first"})
    r_set = _rec(ID_B, "set", "BC-1", {"status": "done", "title": "second"})

    text_fwd = "\n".join([r_add, r_set]) + "\n"
    text_rev = "\n".join([r_set, r_add]) + "\n"

    items_fwd, _ = parse_ledger(text_fwd)
    items_rev, _ = parse_ledger(text_rev)

    fold_fwd = fold(items_fwd)
    fold_rev = fold(items_rev)

    assert len(fold_fwd.items) == 1
    assert fold_fwd.items[0].status == "done"  # B > A, so B wins
    assert fold_fwd.items[0].title == "second"
    # Order-independent: same records, reversed input, same folded state.
    assert fold_fwd.items[0].to_dict() == fold_rev.items[0].to_dict()


def test_malformed_line_becomes_finding_not_exception():
    text = "\n".join(
        [
            _rec(ID_A, "add", "BC-1", {"title": "ok"}),
            "{ this is not json",
            '{"id": "not-a-ulid", "op": "add", "key": "X"}',
            "",
        ]
    )
    records, findings = parse_ledger(text)
    assert len(records) == 1
    assert records[0].key == "BC-1"
    assert len(findings) == 2
    assert all(isinstance(f, Finding) for f in findings)
    assert {f.kind for f in findings} == {"malformed"}


def test_load_items_on_temp_registry_and_ledger():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / ".agentq").mkdir()
        ledger_rel = "docs/BC.ledger.jsonl"
        (root / "docs").mkdir()
        (root / ledger_rel).write_text(
            "\n".join(
                [
                    _rec(ID_A, "add", "BC-1", {"title": "Alpha", "group": "M01", "status": "todo"}),
                    _rec(ID_B, "close", "BC-1"),
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        registry = {
            "version": 1,
            "ledgers": [{"id": "bc", "kind": "tracker", "path": ledger_rel}],
        }
        (root / ".agentq" / "ledgers.json").write_text(json.dumps(registry), encoding="utf-8")

        items = load_items(root, ledger_id="bc")
        assert len(items) == 1
        assert items[0].key == "BC-1"
        assert items[0].status == "done"
        assert items[0].title == "Alpha"
        assert items[0].group == "M01"


def test_duplicate_id_is_deduped():
    text = "\n".join(
        [
            _rec(ID_A, "add", "BC-1", {"title": "once"}),
            _rec(ID_A, "add", "BC-1", {"title": "twice"}),  # same id: dup
        ]
    )
    records, findings = parse_ledger(text)
    assert len(records) == 1
    assert any(f.kind == "duplicate-id" for f in findings)
    result = fold(records)
    assert len(result.items) == 1
    assert result.items[0].title == "once"  # the duplicate never applied


def _run_all():
    tests = [
        ("fold_is_order_independent_and_last_writer_wins",
         test_fold_is_order_independent_and_last_writer_wins),
        ("malformed_line_becomes_finding_not_exception",
         test_malformed_line_becomes_finding_not_exception),
        ("load_items_on_temp_registry_and_ledger",
         test_load_items_on_temp_registry_and_ledger),
        ("duplicate_id_is_deduped", test_duplicate_id_is_deduped),
    ]
    passed = 0
    failed = 0
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print(f"PASS {name}")
        except Exception as exc:  # noqa: BLE001 - report and continue
            failed += 1
            print(f"FAIL {name}: {exc!r}")
    print(f"\n{passed} passed, {failed} failed")
    return failed


if __name__ == "__main__":
    raise SystemExit(_run_all())
