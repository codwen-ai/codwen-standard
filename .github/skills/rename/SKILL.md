---
name: rename
description: Rename, remove or rebrand a term across a repository the right way — census (classify every hit) then plan then apply display-only then regen then gate. Use whenever asked to rename a product, remove a term, or do a rebranding, in any repo. Never hand-grep or sed.
applyTo: '**'
---

# Rename / rebrand / remove a term — the correct way

A rename is a **build**, not an edit. Never `sed`/`-replace`/codemod blindly: the same word is three
different things and a blind replace corrupts two of them.

## Procedure (do these in order)

1. **Census first (read-only).**
   `codwen rename census --root <repo>` (or `--manifest <file>`). It classifies every occurrence:
   - **display** — copy a person reads → will be rewritten
   - **ident** — identifier/env/host/alias → **frozen**
   - **record** — ADR/ledger/legal/tracker → **never touched**
   - **generated** — built from a source → **regenerate**
   Read the totals and the files table BEFORE editing anything. If the repo has no manifest, write
   one at `.rename/<id>.json` (see `docs/rename.md`); copy the shape from an existing rebrand.

2. **Plan.** `codwen rename plan` → `.rename/<id>-inventory.md` and `<id>-plan.md`. The plan is a list
   of slices, each with its blast radius and verify command. Work one slice at a time.

3. **Apply display-only.** `codwen rename apply` (report-only) → review → `codwen rename apply --write`.
   It rewrites ONLY display; ident/record/generated are untouched by construction, and it is idempotent.

4. **Regen.** `codwen rename regen` — run the manifest's commands for generated artifacts. **Never**
   hand-edit a generated file (the next regen reverts it; a byte-hash gate fails). Common ones:
   tokenizer pins, `lastmod.generated.json`, SDK `src/generated/*`, agent-kit bundle, atlas `problems.jsonl`, i18n.

5. **Gate.** `codwen rename gate` must be green. The baseline may only SHRINK. A NEW display
   occurrence of the retired term is a failure — fix it, or (only for a genuine record) add the path
   to `skipPaths` in the manifest. A pre-commit hook runs the same gate; do not `--no-verify` it.

6. **Land safely.** Do the work in a **leased slot**, commit **explicit paths**, land, and verify by
   **content** (not by branch name). A rename touches many files — never edit the shared clone directly.

## Hard rules

- **Before any edit** you must have run `census`. Skipping it is the slowness (grep-file-by-file) and
  the wrongness (missed variants, corrupted ids).
- **`codwen rename lint`** names the files a blind replace would corrupt (a file mixing display with
  protected occurrences). If it is non-empty, the only safe writer is `apply`.
- **Store republication**: an app's *id* usually stays (a new id is a new listing, losing installs and
  reviews). Only the listing copy + screenshots change. Put copy changes in their own slice.
- **Identifiers that must move** (host, env) are a **shim** — read both old and new, migrate the data
  — never a silent rename. List them under `shims` in the manifest.
- Report progress as measured counts from the census, never "I renamed it".

## Why it matters

Measured on the codai rebrand: a blind sweep broke model ids, home paths and OAuth ids **three times
in one session**; and "hand-grep file by file" ran for hours and still missed variants. The census +
classify + gate loop is what turns a multi-hour, error-prone task into one reviewable pass.
