# @codwen/ledger

A small, read-only TypeScript SDK for the Codwen ledger - the append-only
`*.ledger.jsonl` record log documented in `docs/ledger.md`. No runtime
dependencies; Node built-ins only; `engines.node >= 22`.

## Source of truth

The `*.ledger.jsonl` file is the source of truth. It is an append-only log of
JSON records, one per line, keyed by a ULID, merged by git with
`*.ledger.jsonl merge=union`. Any CSV or Markdown you see is a GENERATED view
of the fold, never the real state.

This SDK only READS: it parses the log, replays it (the fold) and hands you the
current items. It never writes, locks or commits - use the `codwen` CLI for
that.

## Install

Inside this monorepo, add it as a workspace dependency:

```jsonc
{
  "dependencies": { "@codwen/ledger": "workspace:*" }
}
```

It has no dependencies of its own, so nothing else needs installing.

## Use

```ts
import { loadItems, loadLedger, parseLedger, fold } from '@codwen/ledger';

// The common case: resolve the registry, read the ledger, fold it.
const items = await loadItems('/path/to/repo');            // single-ledger registry
const bc = await loadItems('/path/to/repo', 'bc');         // named ledger (id or kind)

for (const it of items) {
  console.log(it.key, it.status, it.title ?? '', it.group ?? '');
}

// Richer form: items, byKey index, and every finding the read/fold produced.
const { items: rows, findings } = await loadLedger('/path/to/repo', 'bc');
```

### Parsing a string you already have

```ts
import { parseLedger, fold } from '@codwen/ledger';

const { records, findings } = parseLedger(fileText); // malformed lines => findings
const { items, byKey } = fold(records);
```

A malformed line (torn write, hand edit) is reported as a `Finding`, never
thrown - so a partially corrupted log still yields the state it can.

## API

| export           | signature                                                              |
| ---------------- | ---------------------------------------------------------------------- |
| `parseLedger`    | `(text: string) => { records: LedgerRecord[]; findings: Finding[] }`   |
| `fold`           | `(records: LedgerRecord[]) => { items: LedgerItem[]; byKey: Map<string, LedgerItem>; findings: Finding[] }` |
| `readLedgerFile` | `(path: string) => Promise<{ records: LedgerRecord[]; findings: Finding[] }>` |
| `readRegistry`   | `(root: string) => Promise<LedgerRegistry>`                            |
| `findLedger`     | `(reg: LedgerRegistry, idOrKind?: string) => LedgerDescriptor \| null` |
| `ledgerFile`     | `(root: string, ledger: LedgerDescriptor) => string`                   |
| `loadItems`      | `(root: string, ledgerId?: string) => Promise<LedgerItem[]>`           |
| `loadLedger`     | `(root: string, ledgerId?: string) => Promise<{ items; byKey; findings; ledger }>` |

Types: `LedgerRecord`, `LedgerItem`, `LedgerView`, `LedgerDescriptor`,
`LedgerRegistry`, `Finding`. Constants: `LEDGER_VERSION`, `REGISTRY_PATH`,
`LEDGER_EXT`, `STATUS`, `OPS`, `KINDS`.

## The fold, in one line

Sort records by ULID `id`, dedupe by `id`, apply each `op` in order (last writer
wins per field; `claim` sets the owner, `close`/`drop` set the status, `note`
appends to notes), then emit items sorted by `group` then `key` with deleted
items dropped.

## Verification

Type-checked with:

```
npx --yes typescript@latest --noEmit --strict --module nodenext \
  --moduleResolution nodenext --target es2022 src/index.ts
```

and syntax-checked with `node --check` on a type-stripped transcription.
