# The Codwen Ledger

One append-only, git-native record log for the state agents must not lose: work
trackers, handoffs and memory notes. It replaces "several agents edit one shared
file" with "several agents append records to a file git can always merge".

## The problem it removes

A tracker CSV or Markdown file edited in place by N agents loses updates on every
merge and produces torn or duplicated rows. Measured on this machine (2,127
sessions): 446 mentions of a tracker conflict across 167 sessions, and 535 of
duplicate/torn rows. The fix is not a better lock - it is a file that is never
edited in place.

## The shape

A ledger is a file ending in `.ledger.jsonl`. One change is one line: a JSON
object. Lines are only ever appended. Git merges two appends with the built-in
`union` merge driver (declared in `.gitattributes`), so two writers never
conflict.

```json
{
  "v": 1,
  "id": "01JQ8Z3M5W7T0P2QD8N6R4VAHB",
  "ts": "2026-11-30T12:34:56.789Z",
  "by": "term-167788",
  "op": "add",
  "key": "BC-0317",
  "set": { "title": "Inbox direction", "status": "todo", "group": "M09" },
  "hash": "a1b2c3d4e5f60718"
}
```

| field   | meaning                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `v`     | ledger schema version (1)                                                                                                       |
| `id`    | ULID, unique per record. This is the idempotency key and the sort key.                                                          |
| `ts`    | UTC timestamp, millisecond precision                                                                                            |
| `by`    | writer: agent session, user, or machine                                                                                         |
| `op`    | `add` `set` `note` `close` `reopen` `drop` `claim` `release` `delete`                                                           |
| `key`   | the item id the record is about (the tracker row id)                                                                            |
| `set`   | fields to merge into the item (`title`, `status`, `group`, `owner`, `priority`, `evidence`, `paths`, `deps`, or any repo field) |
| `note`  | free text appended to the item's notes                                                                                          |
| `why`   | the reason, for an audit trail                                                                                                  |
| `paths` | globs the item touches (the input to a conflict forecast)                                                                       |
| `hash`  | content hash of `(op,key,set,note)`, so a retried command is a no-op                                                            |

## How state is derived (the fold)

The fold is a pure function of the set of records, so the same log always yields
the same state on every machine:

1. read the lines; a line that is not a valid record is a **finding**, never
   silently dropped;
2. dedupe by record `id`;
3. sort by `id` (a ULID sorts by creation time);
4. apply each op in order; last writer wins per field; `claim` sets the owner,
   `close`/`drop` set the status, `note` appends to notes;
5. emit items sorted by `group` then `key`.

Because two commands that mean the same thing carry the same `hash`, repeating
one is a no-op - the log does not grow and nothing is committed.

## Views are generated, never edited

The CSV and Markdown people read are **generated** from the fold. The registry
declares which views a ledger has:

```json
{
  "version": 1,
  "ledgers": [
    {
      "id": "bc",
      "kind": "tracker",
      "path": "docs/BC-TRACKER.ledger.jsonl",
      "views": [
        { "format": "csv", "path": "docs/BC-TRACKER.csv" },
        { "format": "md", "path": "docs/BC-TRACKER.md" }
      ],
      "columns": {
        "key": "ID",
        "title": "Item",
        "status": "Status",
        "group": "Epic",
        "updated": "Updated"
      }
    }
  ]
}
```

The gate `tracker.ledger` fails when a view no longer equals a fresh fold - that
is a hand-edited view, and the fix is always `codwen track view --tracker bc`.

## Concurrency, in one paragraph

There is no lock and no queue. Two agents appending get two lines; git's `union`
driver keeps both; the fold dedupes and orders them. A push race is resolved by a
bounded `pull --rebase` then push - and because the ledger is append-only, a
rebase never conflicts on it. A writer never waits for another writer.

## Handoffs and memory are the same format

`codwen handoff add` and `codwen memory add` write ledgers of `kind`
`handoff`/`memory`. A handoff is a record with `note` (the body) and `paths`; a
memory note is a record with `note` and a `group` (the topic). One reader, one
writer, one sync path - learned once, reused everywhere.

## Commands

```
codwen track init  [--ledger <id>] [--kind tracker] [--path <file>] [--view csv,md]
codwen track add   --tracker <id> --id <ITEM> --title "..." [--group G] [--status S] [--owner O] [--priority P] [--paths a,b] [--deps x,y] [--as <item>] [--commit] [--push]
codwen track set   --tracker <id> --id <ITEM> [fields...] [--commit] [--push]
codwen track note  --tracker <id> --id <ITEM> --note "..." [--commit] [--push]
codwen track close|reopen|drop --tracker <id> --id <ITEM> [--evidence "..."] [--commit]
codwen track claim|release --tracker <id> --id <ITEM> [--by <agent>] [--commit]
codwen track list  [--tracker <id>] [--status S] [--json]
codwen track show  --tracker <id> --id <ITEM> [--json]
codwen track view  [--tracker <id>] [--commit]
codwen track check [--tracker <id>] [--json]
```

An **unknown flag is an error**, never a silent no-op: a mistyped or invented flag exits non-zero and
lists the flags that command accepts. The prose a tracker renders goes in `--evidence "..."`; there is
no `--notes` - free text appended to an item's notes is `--note "..."` (singular).

`codwen handoff add|list|show` and `codwen memory add|list|search|show` share the
same engine.

## Running it from any repo

`codwen track init` also writes `scripts/track.mjs`, a dependency-free shim that
resolves `@codwen/standard` from the local `node_modules`, the global npm root, or
`codwen` on `PATH`, so `node scripts/track.mjs list` works in any clone, on any
machine, without installing anything by hand.

### The style the shims ship in, and what to do if your formatter disagrees

The three generated files (`scripts/track.mjs`, `scripts/codwen.mjs`,
`scripts/check-ledger.mjs`) are committed into the consumer's repository, so they
are emitted in **Prettier's default style**:

- double quotes, semicolons, 2-space indent;
- at most 80 columns, LF line endings, no trailing whitespace, a final newline;
- one blank line after the import block, which Biome's `organize-imports` wants and
  which Prettier preserves.

Measured, not assumed: `prettier --check` reports no diff for every shim, both
with no configuration at all and with `printWidth: 80, singleQuote: false` stated
explicitly.

#### Why not "the default of every formatter"

Because those defaults disagree, and that is a fact about the tools, not about
these files: **Prettier defaults to a 2-space indent; Biome defaults to tabs** (and
does not read `.editorconfig` unless configured to). Measured: with no config in
scope, `prettier --check` is clean on the shims while `biome check` reports the
indentation on every one of them. No single file can be a fixed point of both bare
configurations, so a choice had to be made. Prettier's default was chosen because
it is also the common explicit setting, and because a Biome consumer that states
2 spaces gets a clean check.

This is deliberately **not** this repository's own source style (4-space indent,
single quotes): the shims are a consumer artefact, and no formatter default matches
a hand style.

#### If your formatter is configured differently

Pick one and stay there:

- **Biome**: set `formatter.indentStyle = "space"` and `indentWidth = 2` (that is
  what the repos on this machine do), or exclude the three files with `files.includes`
  negations. With the indentation set, `biome check` reports no diff for the shims -
  measured.
- **Prettier with a custom config** (for example `singleQuote: true`): nothing to
  do - `codwen track init` appends the three shims to `.prettierignore` alongside
  the generated ledger views (idempotent), so Prettier does not inspect them at
  all. If a previous init ran before this, re-run it: the missing lines are added.
- **A hook that reformats instead of failing** (a pre-commit that runs the
  formatter over the staged files and re-stages them): the committed shim then
  carries that repository's style instead of the shipped one. The behaviour is
  identical, so this is safe, but `codwen track init` will write the shipped style
  back the next time it runs, and the two will show up as a diff. Excluding the
  three files (which init does) is what stops that churn - measured on a repo here
  whose hook reformatted a refreshed shim into its own quote style and wrapping.
- **Any tool**: ignoring them is stable, because they are regenerable. A later
  `codwen track init` writes them back in the shipped style.

Either way the generated text is the source of truth: a committed copy that
differs from what `codwen track init` writes is drift, and this repository's test
suite fails on it.

## What this is NOT

Not a database, not a CRDT, not a server. The source of truth is the git
repository; syncing between machines is `git push` / `git pull`. A dashboard or a
service that wants the data reads the folded JSON - no shared database to run.

## The rest of the toolkit (1.7.0)

```
codwen compact [--ledger <id>] [--keep N]   fold old records into one snapshot; the tail stays append-only
codwen task claim|next|release|block|done|list --ledger <id> --id <ITEM> [--by <agent>] [--ttl <ms>]
                                            a claimable queue over the ledger: no lock, no DB; next skips open deps
codwen doctor [<repo> ...] [--md]           fleet view: every ledger, counts and every finding
codwen sign keygen|sign|verify [--ledger <id>] --key <file>   ed25519 signatures over records
codwen sync --repo <owner/name> [--ledger <id>] [--dry-run]   two-way GitHub Issues sync (idempotent by ULID)
codwen decision add --id X --title "..." --why "..."          decisions as a ledger kind
```

`codwen track init` also writes `scripts/codwen.mjs` (a shim for EVERY subcommand)
and `scripts/check-ledger.mjs` (the gate that fails on a hand-edited view). The
read-only SDKs live in `sdk/ts` (TypeScript) and `sdk/python` (Python) and only
ever READ the `*.ledger.jsonl`.
