# Performance

The gate and hook numbers this repository defends, and the budget for each. `codwen perf` reads this
table (a `| name | seconds |` row per gate) and compares it with `codwen.standard.json` → `perf.baseline`,
so a slow-down shows up as a regression rather than being felt.

Keep one row per gate, hook and CI lane. When a number improves, re-run `codwen perf --update`.

| gate / hook      | seconds | budget | notes                                          |
| ---------------- | ------- | ------ | ---------------------------------------------- |
| pre-commit       | 3       | 5      | staged files only, formatting + fast lint       |
| pre-push         | 25      | 45     | affected packages, typecheck + unit tests       |
| ci:pr            | 90      | 180    | affected packages, cached                       |
| ci:main          | 300     | 600    | everything, cold allowed                        |

## Levers applied

- [ ] **Remote cache** — Turbo/Nx remote cache or `actions/cache` across CI runs.
- [ ] **Affected-only** — CI runs only the packages the change touches.
- [ ] **Staged scope** — the pre-commit hook filters to staged files (lint-staged / `{staged_files}`).
- [ ] **Parallel** — independent hook commands and gates run concurrently.

## Budget rule

State here what happens when a budget is exceeded: a comment on the PR, a fail, a warning. Silence is
not a policy — an unnamed budget is a number nobody defends.
