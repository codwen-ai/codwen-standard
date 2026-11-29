# Performance

`codwen check` is meant to be run constantly - in a hook, in a task, in CI - so it must answer in
milliseconds on a whole repository, and the number must be honest. This page states what was measured,
how, and the design decisions that produce it.

## Measured

Measured on 2026-11-29 on this machine (Windows 11, one warm filesystem). "files scanned" is the file
list after the always-ignore set; "walk" is the parallel walk alone; "total" is the whole `check`.

| repository   | files scanned | walk     | total    |
| ------------ | ------------- | -------- | -------- |
| E:\gh\vitals | 2 676         | 20 ms    | 73 ms    |
| E:\gh\brivio | 50 454        | 316 ms   | 1 218 ms |
| E:\gh\mmo    | 105 571       | 1 029 ms | 1 662 ms |
| E:\gh\codai  | 85 748        | 690 ms   | 2 530 ms |

## Why it is fast

- **The file list is built once, in parallel (concurrency 24).** A serial walk of an 85 000-file
  repository costs about 1 second on its own, which would dominate everything else. Directory listing
  is IO-bound, so `buildFileList` keeps up to 24 directory reads in flight and the walk drops to a few
  hundred milliseconds. The list is filtered by the always-ignore set and sorted, and every `glob()`
  afterwards is an in-memory lookup.
- **The literal-path fast path.** A pattern with no `*`, `?` or `{` is an O(1) existence test
  (`existsSync`): no walk, no pattern matching. Checks like `file-exists: ["README.md"]` cost nothing.
- **The index on basename and extension.** `**/*.<ext>` and `**/<name>` patterns are answered from two
  maps built once (extension -> paths, basename -> paths). Anything else falls back to the full scan,
  so the fast path can never change the answer.
- **One shared, bounded file reader.** `createFileReader` reads each file at most once per run and
  caches it - `.gitignore` is read by three facets, `README` by two. A cached file is at most 256 KiB
  (`maxFileBytes`); past a 200 MiB cache budget (`maxTotalBytes`) a file is still returned, it is just
  not retained, so a check is never silently starved.
- **Per-check caps.** A `text-match` check scans at most 150 files and 4 MiB before it stops
  (`MAX_FILES` / `MAX_TOTAL_BYTES`). This bounds the worst case on a repository with large sources.
- **The always-ignore set.** `node_modules`, `.git`, build output (`dist`, `build`, `target`, `.next`,
  `.turbo`), virtualenvs, worktrees (`.wt`) and caches are pruned by directory name during the walk, so
  they are never listed, never matched and never read.

## Truncation is reported, not hidden

When a `text-match` scan hits a cap and the answer would be a pass, the check returns `info`, not
`pass`, with the message "(inconclusive: scanned X of Y file(s); re-run with --deep)". A sampled scan
is never reported as a fact. This is deliberate: a fast, slightly incomplete `none`/`all` scan that
claimed success would be worse than a slow, complete one.

## `--deep`

`--deep` removes the caps (`DEEP_MAX_FILES` 200000, no byte limit) and turns the checks that spawn a
process (`custom-script`) or hit the network (`http-probe`) on, instead of skipping them. Use it when
you need a conclusive answer rather than a sampled one - a CI job, or an audit - and expect it to take
proportionally longer. The default run is the fast, sampled one; `--deep` is the conclusive one.
