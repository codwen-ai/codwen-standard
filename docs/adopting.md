# Adopting the standard in an existing repository

Adoption is opt-in and gradual. There is no migration, no scaffold run, and nothing is enforced until
you say so. Three steps, and each one is safe to stop after.

## Step 1 - look

Run the checker against the repository. No install needed:

```
npx @codwen/standard check --root .
```

or, from a checkout of the standard itself, pointed at another repo:

```
node bin/codwen.mjs check --root E:\gh\my-project
```

This is the whole first step: read what it says. Nothing was written, nothing was changed, and the
exit code is 0 even for a project missing everything.

## Step 2 - record the profile

If the repository has a `codwen.project.json`, the runner already knows its kind and picked a profile.
Pin it explicitly so the choice is committed and reviewable:

```
codwen init --write
```

`init` writes a `codwen.standard.json` with the derived `profiles` and `surfaces` and an empty `facets`
map. It refuses to overwrite an existing file, so it is safe to run twice. Open the file and drop any
profile you do not want. `core` is always applied.

## Step 3 - escalate what you have decided

Read the report, then turn the facets you care about from report-only into enforced, one at a time.
The mechanics are in `escalations.md`; the short version is:

1. For a facet you have fully satisfied, set `"enforce": "error"`.
2. For a facet that still has old debt, freeze that debt and enforce only new failures:

   ```
   codwen check --update-baseline --write
   ```

   then set `"enforce": "new"` on the facet.

Do this per facet, in whatever order is useful. Everything you have not touched stays `warn`.

## What the first report will look like

A repository that has never seen the standard reports several missing facets on the first run. That is
expected and correct: the standard is a list of capabilities, and most repositories have not written
down all of them, even when the capability exists in code. The first report is a to-do list, not a
verdict. Concretely, expect:

- a handful of `Missing (N facets)` blocks, most severe first, each with the one action that fixes it;
- some facets reported as `note` (`info` status) - the inconclusive scans the engine refuses to call a
  pass;
- a summary line ending in `[ok] no blocking findings`, because nothing is enforcing yet.

The numbers on day one say more about how much of the project's implicit knowledge was never written
down than about the project's quality.

## Silencing a facet you deliberately do not want

If a facet does not apply to your project and never will, turn it off. Add the facet id to `off` (or
set `"enforce": "off"` on it):

```json
"off": ["analytics.events", "seo.aeo"]
```

A disabled facet is recorded as `disabled` in the report, and counted under `off` in the summary. It is
**never** recorded as `pass`: the report will not claim you satisfy something you switched off, because
that would be a lie. `codwen validate` checks that every id in `off` names a real facet.

Prefer `off` over a waiver when the facet is genuinely not applicable; prefer a waiver (`escalations.md`)
when it does apply but you are not ready yet.

## Why a big repository legitimately shows many findings on day one

The checks are per capability, not per file, so the count grows with the number of capabilities the
project *could* have, not with its size - and a big, old repository has more implicit capabilities that
were never written down. A large repository is also more likely to hit the scan caps on `text-match`
checks, which the engine reports as `info` ("inconclusive") rather than a false pass; re-run with
`--deep` (see `perf.md`) to make those conclusive. The honest reading of a big first report is "here is
the written-down standard this project was never held to", which is exactly what the baseline and the
per-facet escalation were built for.
