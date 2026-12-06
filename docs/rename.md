# `codwen rename` — rename/rebrand as code

A rename, removal of a term, or a full rebrand is **not a search & replace**. It is a graph rewrite
with a ripple: the same word means three different things, and a blind `sed`/`-replace` corrupts two
of them. This package makes the operation deterministic, reviewable and finishable — one manifest,
five steps, one gate.

```
census   ->  plan   ->  apply   ->  regen   ->  gate
read-only    docs       display    generated   ratchet
```

## The four classes (why a blind replace is wrong)

| class | what it is | what happens |
|---|---|---|
| **display** | copy a person reads (UI strings, locales, docs, store listing, NOTICE) | `apply` rewrites it |
| **ident** | an identifier: `CODAI_*`, `x-codai-*`, `@codai/*`, `ro.codai.phone`, a model id, a host | **frozen** — never rewritten |
| **record** | evidence: ADRs, the ledger, legal, trackers, CHANGELOG | **never touched** (rewriting falsifies it) |
| **generated** | built from a source (`*.generated.*`, SDK, tokenizer pins, i18n) | **regenerated**, never hand-edited |

The classifier decides from the **path** (record/generated surface) and the **line context**
(identifier shape, string literal, prose surface). It is the same predicate the gate and the
pre-commit guard use, so they can never disagree.

## The manifest — `.rename/<id>.json` (single source of truth)

```json
{
  "id": "codai-to-codwen",
  "brand": { "from": "codai", "to": "Codwen" },
  "rewrites": [{ "from": "codai", "to": "Codwen" }],
  "keepPatterns": ["x-codai-", "@codai/", "codai.ro", "CODAI_", "codai-inference"],
  "skipPaths": ["plan/", "docs/decisions/", "docs/legal/", "CHANGELOG"],
  "recordGlobs": ["**/*.ledger.jsonl", "docs/CODAI.csv"],
  "generated": [{ "glob": "packages/sdk/src/generated/**", "command": "pnpm --filter @codai/sdk gen" }],
  "shims": [{ "kind": "env", "from": "CODAI_FOO", "to": "CODWEN_FOO", "note": "read both one release" }]
}
```

Validation is fail-closed: a manifest with no `rewrites`, a malformed pair, or a non-array field is
refused with every problem listed at once.

## Commands

```bash
codwen rename census                 # read-only: every occurrence, classified. --out <file> to save
codwen rename plan                   # writes .rename/<id>-inventory.md and <id>-plan.md (slices)
codwen rename apply                  # report-only; --write performs the display rewrite (idempotent)
codwen rename lint                   # names files a BLIND replace would corrupt → exit 1
codwen rename gate                   # exit 1 on a NEW display occurrence vs .rename/<id>.baseline.json
codwen rename gate --write-baseline  # record today's offenders as the (shrinking) baseline
codwen rename regen [--only <prefix>] [--dry-run]   # run the generated-artifact commands
```

Common options: `--manifest <file>`, `--id <id>`, `--root <dir>`.

## The agent procedure (never hand-grep)

1. **census** first — read the totals and the files table. This is where correctness is decided.
2. **plan** — read the slices; each names its blast radius and its verify command.
3. **apply** (report-only), review the diff, then `--write`.
4. **regen** — run the manifest's commands; never edit a generated file by hand.
5. **gate** — must be green (a smaller baseline is progress; a NEW offender is a failure).
6. Do it in a **leased slot**, commit explicit paths, **land**; verify the result by content.

`lint` exists because a whole-file replace is the failure mode that broke identifiers three times in
one session on the codai rebrand — a file that mixes display with protected occurrences is flagged so
the sweep can only ever touch the display ones.

## Generated artifacts are regenerated, not edited

A hand edit to a generated file is reverted by the next regen (often a sibling agent's) and fails a
byte-hash gate. The manifest names the command; `regen` runs it. Examples that bit the codai rebrand:
the tokenizer pins (`hybrid-stage1`, `artifact-en-balanced`), `lastmod.generated.json`, the SDK
`src/generated/*`, the agent-kit bundle, the atlas `problems.jsonl`, i18n catalogues.

## Identifiers that genuinely must move

Some identifiers cannot stay (a host, an env var when the ADR is superseded). Those are not a sweep —
they are a **shim**: read both the old and the new, write the new, migrate the data, then drop the
old. List them under `shims` so they are planned and visible, never silently renamed.

## Tracking a rename (append-only ledger, resumable)

Record the rename as one tracker in the repo's ledger, one row per slice (`codwen rename plan` names
the slices). A `continuă` then resumes from the first open row instead of re-grepping:

```bash
codwen track add   --tracker <repo> --id RN-1 --title "rename: apps/web display copy"   --status open
codwen track add   --tracker <repo> --id RN-2 --title "rename: locales RO+EN"           --status open
codwen track set   --tracker <repo> --id RN-1 --status done --evidence "landed:<sha>"
```

The same ledger is the union the fleet reads (Vitals), so a rename is visible and cannot be silently
half-done. The gate is the other half of the guarantee: a slice is only "done" when `gate` is green
on the current tree.

## Adopting it in a repo

1. Write `.rename/<id>.json` — copy the shape above; the `keepPatterns` and `skipPaths` carry the
  repo's own identifier policy (for codai, the frozen ids live in `brand/brand.json` + ADR 0013).
2. Run `codwen rename census` and read the totals — the first census IS the inventory.
3. Add the pre-commit guard (`templates/hooks/rename-guard.mjs`) so a NEW old spelling cannot be
  introduced while the debt is being burned down.
4. `codwen rename gate --write-baseline` to freeze today's debt; then burn it down (the baseline may
  only shrink). Add the gate as a CI step so it cannot regress.

## Where the codai rebrand stands (2026-12-06)

The **display** half is largely done in-repo, but the census keeps finding residue on **public**
surfaces (product copy, hosts, store listings) and on **identifiers** the ADR deliberately froze. The
remaining work is exactly the slices `codwen rename plan` prints; nothing is "done" until `gate` is
green and every slice's verify command passed. The frozen identifiers (env, hosts, app ids) are
`shims`, not sweeps.
