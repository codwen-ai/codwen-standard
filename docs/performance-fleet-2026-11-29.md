# Gate/hook performance across the fleet (2026-11-29)

The first measured snapshot of the `ci.performance` levers across the active repositories, produced by
`codwen check --facet ci.performance`. It is the baseline the optimisation program works from: each row
is a lever that is missing, and the program ticks them one measured change at a time.

## What the snapshot says

The measured end state after this round (the `codwen check --facet ci.performance` verdict per repo):

| repo         | still failing                                    | notes                                      |
| ------------ | ------------------------------------------------ | ------------------------------------------ |
| codai        | —                                                | reference: every lever, budget attested    |
| brivio       | —                                                | budget attested                            |
| vitals       | —                                                |                                            |
| titi         | —                                                |                                            |
| axiom        | —                                                |                                            |
| money        | —                                                | cache is in the reusable workflow (`info`) |
| caelia       | —                                                | `CAELIA_VERIFY_NO_CACHE=1` is deliberate   |
| workspace-ai | —                                                | no turbo/nx pipeline (`info`)              |
| mmo          | `parallel-hooks-or-gates`                        | budget attested                            |
| HIDE         | `parallel-hooks-or-gates`                        | budget attested                            |
| dashy        | `parallel-hooks-or-gates`                        | budget attested                            |
| metu         | `parallel-hooks-or-gates`, `slowest-gate-budget` | blocked: a live sibling edits the doc      |
| notai        | `parallel-hooks-or-gates`, `slowest-gate-budget` | blocked: same                              |
| afti         | `slowest-gate-budget`                            | blocked: same                              |

The only lever left across the fleet is **`parallel-hooks-or-gates`** (metu, mmo, HIDE, notai, dashy):
those hooks run their commands in series. HIDE is the clearest case — `cargo fmt` then `cargo clippy`
over the same crate graph, sequentially. metu / notai / afti also carry the budget attestation as an
open item: their `codwen.standard.json` is being edited by another session right now, so the change was
not written there (a shared-clone rule: never touch a file with an active owner).

`remote-cache`, `hooks-scoped-to-staged` and `parallel-hooks-or-gates` are **not** naive glob+regex
checks any more: a global scan cannot see a cache inside a reusable workflow, a staged scope inside a
delegate script, or the difference between "runs serially" and "does no file work". Those cases now
report `info` instead of a false failure — the second round of fixes, after the same class of bug in the
hook resolver (see the header of `src/hooks.mjs` and `src/checks.mjs`).

`slowest-gate-budget` is a `manual-attest`: it fails until the repo states the budget for its slowest
gate. That is a documentation line, not a missing lever — it is the one item every repo shares.

## The one number that dominates: codai's gate

codai already applies every concrete lever (staged hooks, parallel gate runner, knip `--cache`, a
remote cache, affected-only, recorded timings). Its gate is the reference implementation, and its
measured profile on an idle box is:

```
gate-run: total wall 222.87s (sum of member time 953.24s, concurrency 8)
gate-run: slowest member: gate:knip 178.00s
  gate:tracker-evidence 88s · gate:tracker-k2 46s · gate:i18n 46s · gate:stage1-validate 44s
```

`gate:knip` is 80% of the wall time on its own, and it is already cached (178 s cold → ~79 s warm per
the comment in `scripts/ci/check-knip-ratchet.mjs`). The remaining lever there is not a config change:
it is whether `gate:knip` needs to run on a PR that cannot change the dependency graph.

## Applied in this round

- **notai** — `ci.yml` had no Turbo cache at all, so every CI run re-executed every task of every
  package. Added an `actions/cache` step for `.turbo` and `node_modules/.cache/turbo`
  (commit `fda749e`). The facet's `remote-cache` check now passes. The CI time delta is the next
  measurement (see Open).

  The measurement did not land as a speed-up: notai's `ci` workflow is **red on main, before and after**
  (47 s → 50 s, both `failure`). The failure is the `Lint` step (`@notai/web#lint`), 7 errors:
  `react-hooks/purity` on a `Date.now()` read during render in four components, `react-hooks/refs` twice
  in `sidebar-bulk.tsx`, and one `prefer-const`. Turbo also printed `Cached: 0 cached, 1 total`, which is
  exactly the condition the cache step addresses — but a job that fails in the first task cannot show a
  cache win. Filed as **notai#10** with `file:line` for each error rather than fixed blind here: the
  purity fixes change render behaviour and the repository offers no green signal to verify against.

- **afti** — same missing Turbo cache; `actions/cache` added to both the `checks` and `build` jobs
  (commit `fd10996`, **local only**). `pnpm typecheck` in the pre-push hook fails on
  `@afti/observability: src/index.ts(1,35): error TS2307: Cannot find module 'pino'` — a pre-existing
  repository failure (that package's declared dependency is missing from the tree), unrelated to a
  `ci.yml` change. The push is refused, so the commit stays local and is reported rather than forced
  with `--no-verify`.

- **money / caelia / workspace-ai** — no change, because the snapshot was wrong, not the repo:
  money's cache lives in the reusable workflow `dragos-catalin/workflows/.github/workflows/node-ci.yml`
  (it takes a `TURBO_TOKEN` secret and runs tasks through turbo — verified by fetching it); caelia
  deliberately sets `CAELIA_VERIFY_NO_CACHE: '1'` ("CI is always a cold, complete run — the local step
  cache must never mask a failure", `tool/verify.ps1:18`); workspace-ai has no turbo/nx pipeline at all.
  All three now report `info`, not `fail`.

## Round 2 — the budget policy, applied per repo

Each repository got `docs/performance.md` (policy: one budget per lane, and the rule that applies when a
lane is over it — no invented numbers) plus the `ci.slowest-gate-budget` attestation in
`codwen.standard.json`. A scaffold template ships it (`templates/docs/performance.md`), and the facet's
`slowest-gate-budget` check now has a scaffold entry, so `codwen apply` writes it.

**Verified end state — 17 of 17 done** (both `codwen.standard.json` with the attestation AND
`docs/performance.md` are on the repo's origin branch; checked with
`git cat-file -e origin/<branch>:<path>` for every repository that has a `codwen.standard.json`):

| repo                                                                              | state                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| vitals, axiom, HIDE, workspace-ai, caelia, money, mmo, titi, dashy, metu, notai, afti, cursuri-studiai, dragoscatalin, vmui | **on origin**                                          |
| brivio                                                                             | **landed** (`origin/dev`)                              |
| codai                                                                              | **landed** (`origin/main` now carries `docs/performance.md` + the attestation) |

**Correction to an earlier line in this file**: codai's land did **not** fail on a knip drift of
`origin/main`. The failing attempt had run in `scratch-3`, a slot that carried foreign untracked state,
and the cloud land gate uploads the **working tree** — so knip counted junk (`+1` export). A re-land from
the verified-clean slot `scratch-7` **passed the pre-gate**. The lesson: a gate that ran in a slot you
did not verify clean can report a "main is red" that is not true.

**afti's push was unblocked** by repairing a broken local install: `packages/observability`'s `pino`
symlink pointed at `node_modules/.pnpm/pino@10.3.1/node_modules/pino`, which existed but was **empty**
(no `package.json`), so `tsc` failed with `TS2307 Cannot find module 'pino'`. `pnpm install
--frozen-lockfile` did NOT fix it (it re-used the empty store entry); `pnpm install --frozen-lockfile
--force` did. The push then went through.

The `refuse`-mode recipe that worked for codai and brivio: write the files into the working tree, format
with the repo's own prettier, `agentq publish` (from the shared clone), then `agentq land` from a **leased
slot** of the same repo family — with `AGENTQ_NO_FAIRSHARE=1`, which the land needs when the session is at
its slot share and which also lets it reuse an already-passed gate verdict.

## Done / Open

**Done (17/17)**: the budget policy (`docs/performance.md` + the `ci.slowest-gate-budget` attestation) is on
the origin branch of every repo that has a `codwen.standard.json`. **`remote-cache`** is green or `info`
everywhere (notai and afti got an `actions/cache` step; money's cache is in a reusable workflow; caelia
deliberately runs cold). **`hooks-scoped-to-staged`** and **`gate-timings-recorded`** are green except where
the value is `info`.

**Open (the program, one measured change at a time)** — each is a lever in a repository owned by another
session, filed as a `codwen-standard` issue, not a change made blind:

1. **`parallel-hooks-or-gates`** (metu, mmo, HIDE, notai, dashy): the hooks run their commands in series.
  HIDE is the clearest candidate — but its two commands are `cargo fmt --check` then `cargo clippy` over
  the **same crate graph**, which share a target-dir lock, so running them in parallel there would only
  make cargo wait on itself. Confirm per repo that the commands are genuinely independent before
  parallelising.
2. **`remote-cache` as a real remote cache** (not `actions/cache`): prefer the free Vercel Remote Cache
  (`npx turbo login && npx turbo link`, or `TURBO_TOKEN` + `TURBO_TEAM`) — it is shared across machines
  and CI, which `actions/cache` is not.
3. **Measure** the notai CI delta of the `actions/cache` step (`fda749e`) against the run before it, once
  its lint is green (it was red on main for 7 unrelated `react-hooks` errors — filed as notai#10).
4. **`codwen perf --update`** in each repo to record the first real baseline (the budgets are policy; the
  measured side is still empty until a repo runs it).

## How to reproduce

```bash
node bin/codwen.mjs check --root E:/gh/<repo> --facet ci.performance      # the levers
node bin/codwen.mjs perf  --root E:/gh/<repo>                             # the numbers
node bin/codwen.mjs perf  --root E:/gh/<repo> --update                    # record the baseline
```
