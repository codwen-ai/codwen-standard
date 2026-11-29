# Optimising gates, hooks and feedback loops (research, 2026-11-29)

Every project here runs a stack of local hooks and CI gates. This document is the standing brief for
making them fast **without** losing coverage - the facet `ci.performance` is the machine-checkable
part of it; this page is the reasoning and the method.

## The rule that matters

A slow gate is not a gate. If a pre-commit hook takes 30 seconds, people learn `git commit --no-verify`
and the gate is worse than absent (it is bypassed _and_ trusted). Optimise for **time to honest
feedback**: seconds locally, a couple of minutes in CI.

## What to measure first (never optimise unmeasured)

1. **Per-gate wall time**, not the whole pipeline. The gate runner already prints a per-member table
   (`gate-run: X took Ns`). Keep that as a first-class artifact, not scrollback.
2. **Pre-commit hook time** on a typical commit (target: under ~5 s).
3. **CI pipeline time** on a PR that changed one package (target: a couple of minutes with a warm cache).
4. **Cache hit rate** (build and test). Below ~70% the cache is misconfigured, not unlucky.

Record the numbers in one place per repo (a timings file) so a regression is a diff, not a feeling.

## The four levers, highest leverage first

Measured broadly in the field, these are the levers that actually move the number:

### 1. Remote cache (largest single win: often 60-80% of CI time)

Build and test outputs keyed by content hash, shared across machines and CI runs (Turborepo remote
cache, Nx Cloud, or `actions/cache`). A PR that changed one package reuses everything else. The first
warm run primes; every run after is seconds.

### 2. Run only what changed (affected-only)

Compute the affected package set from the changed files (`turbo run --filter`, `nx affected`, `--since`)
and run tasks for those; keep the full run for `main`. This is why the standard's own check has a
`--changed` mode.

### 3. Scope local hooks to staged files (the local-feedback win)

`lint-staged` / lefthook `{staged_files}` run ESLint/Prettier only on the files in this commit, not the
whole tree. This is the single change that takes a pre-commit hook from tens of seconds to a few.

### 4. Parallel hooks and gates

Husky runs hook commands sequentially; **lefthook** (`parallel: true`, a single Go binary, zero runtime
deps, built-in staged-file globbing) and `turbo run` run independent work concurrently. lint + typecheck

- format in parallel instead of in series is roughly a 2-3x cut of the hook.

## The sliding scale: local fast, CI strict

The local hook and the CI gate should **not** run the same set:

| Where      | Scope                                                     | Budget            | Why                                            |
| ---------- | --------------------------------------------------------- | ----------------- | ---------------------------------------------- |
| pre-commit | staged files, formatting + fast lint + secrets scan       | < 5 s             | keeps the developer committing                 |
| pre-push   | affected packages, typecheck + unit tests                 | tens of seconds   | catches the break before it leaves the machine |
| CI (PR)    | affected packages, full lint/typecheck/test/build, cached | a few minutes     | the real gate, paid once                       |
| CI (main)  | everything, uncached-cold allowed                         | whatever it takes | the release gate                               |

Move a check _up_ this scale (pre-commit -> pre-push -> CI) rather than making it slower where it is.

## What to remove

- A gate that duplicates another (the same lint run twice) or that has never failed in N months.
- A gate that reads the **working tree** when it means the **commit** (it fails on files nobody staged,
  and passes on staged files it cannot see).
- A gate that scans the whole tree when the change touched one package.
- Sequential commands that are independent (lint and typecheck).

Every removal is a change in a trust surface (a hook) - propose it, do not sneak it.

## How this is standardised

- Facet `ci.performance`: machine-checks that hooks are staged-scoped and (preferably) parallel, that a
  remote cache is configured, that CI is affected-only, and that timings are recorded.
- `codwen check --changed`: the standard's own gate is affected-only by construction.
- The gate runner's per-member timing table is the measurement surface already present in every repo.

## Open work (the program)

This is a program across all active repos, done one measured change at a time:

1. Capture the baseline: per-repo pre-commit time, CI time, cache hit rate. (Start: the gate timings
   table each repo's runner already prints.)
2. Apply the four levers where they are missing, largest first (remote cache, affected-only, staged
   scope, parallel).
3. Re-measure; keep the change only if the number moved. Revert what did not (no speculative fixes).
4. Record the before/after per repo, and the one budget number (slowest gate) the repo defends.
