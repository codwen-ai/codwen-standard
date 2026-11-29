# Gate/hook performance across the fleet (2026-11-29)

The first measured snapshot of the `ci.performance` levers across the active repositories, produced by
`codwen check --facet ci.performance`. It is the baseline the optimisation program works from: each row
is a lever that is missing, and the program ticks them one measured change at a time.

## What the snapshot says

| repo         | failing levers                                                              |
| ------------ | --------------------------------------------------------------------------- |
| codai        | `slowest-gate-budget` (attestation)                                         |
| brivio       | `slowest-gate-budget` (attestation)                                         |
| vitals       | `slowest-gate-budget` (attestation)                                         |
| titi         | `slowest-gate-budget` (attestation)                                         |
| axiom        | `slowest-gate-budget` (attestation)                                         |
| metu         | `parallel-hooks-or-gates`, `slowest-gate-budget`                            |
| mmo          | `parallel-hooks-or-gates`, `slowest-gate-budget`                            |
| HIDE         | `parallel-hooks-or-gates`, `slowest-gate-budget`                            |
| notai        | `parallel-hooks-or-gates`, `slowest-gate-budget`                            |
| dashy        | `parallel-hooks-or-gates`, `remote-cache`, `slowest-gate-budget`            |
| money        | `remote-cache`, `slowest-gate-budget`                                       |
| caelia       | `remote-cache`, `slowest-gate-budget`                                       |
| afti         | `remote-cache`, `slowest-gate-budget`                                       |
| workspace-ai | `remote-cache`, `gate-timings-recorded`, `slowest-gate-budget`              |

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

## Open (the program, one measured change at a time)

1. **Remote cache** where it is missing (money, caelia, afti, dashy, workspace-ai): prefer the free
   Vercel Remote Cache (`npx turbo login && npx turbo link`) — it is shared across machines and CI, which
   `actions/cache` is not; `actions/cache` is the fallback when an account is not wanted.
2. **Parallel hooks** (metu, mmo, HIDE, notai, dashy): HIDE's pre-commit runs `cargo fmt` then
   `cargo clippy` in series on one crate graph — the clearest candidate.
3. **`gate-timings-recorded`** (workspace-ai): add a `docs/performance.md` with the per-gate table.
4. **`slowest-gate-budget`**: each repo states one number (the budget for its slowest local and CI gate)
   and what happens when it is exceeded. `codwen perf --update` supplies the measured side.
5. **Measure the notai CI delta** of `fda749e` against the previous run once it completes.

## How to reproduce

```bash
node bin/codwen.mjs check --root E:/gh/<repo> --facet ci.performance      # the levers
node bin/codwen.mjs perf  --root E:/gh/<repo>                             # the numbers
node bin/codwen.mjs perf  --root E:/gh/<repo> --update                    # record the baseline
```
