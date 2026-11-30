# Codwen Standard

The Codwen Standard answers one question for any repository - "what is this project missing?" -
in milliseconds, from data, without running the project's build and without blocking anything.
It is a catalog of _facets_ (capability areas such as `repo.hygiene`, `observability.health` and
`test.strategy`), a set of _profiles_ that choose the facets a project should have, and an optional
per-project document (`codwen.standard.json`). The runner walks the repository once and reports every
missing capability as an advisory finding. Nothing fails a build unless the project itself escalates a
facet to `error` (or opts in to `--strict`), so adopting the standard is always safe.

## Quick start (30 seconds)

Run it against a repository, without installing anything:

```
npx @codwen/standard check --root .
```

From a checkout of this package:

```
node bin/codwen.mjs check
```

Everything is a warning by default. You see what is missing, grouped by facet, most severe first.
Add `--strict` only in CI, when you want those warnings to fail a build.

## A worked example

`codwen check` prints the missing facets, worst severity first, then a summary and a one-line verdict.
Example (abridged) against a small library:

```text
Codwen Standard v1.2.0 - media-tools
kind=library profiles=[core, library] surfaces=[library] 11ms

Missing (1 facet)

MISSING repo.hygiene [core/high] - Repository hygiene
   FAIL readme
        no README at the repository root
        fix: add README.md: what this is, how to install, how to run, how to test
   FAIL gitignore
        no .gitignore
        fix: add .gitignore covering node_modules, build output, .env*, editor and OS files
   FAIL gitignore-covers-env
        .gitignore does not exclude .env files
        fix: add `.env*` and `!.env.example` to .gitignore
   FAIL editorconfig
        no .editorconfig
        fix: add .editorconfig with charset=utf-8, end_of_line=lf, insert_final_newline=true

pass 14 | fail 4 | info 0 | waived 0 | skipped 0 | not-applicable 6 | off 0
[ok] no blocking findings (3 facet(s) satisfying, 1 reported as informational)
```

Passing checks are hidden unless you add `--verbose`. Each facet line shows its `[level/severity]`;
each check shows the one action that makes it pass. A run that reports only `warn` facets exits 0.

## Concepts

- **Facet.** One capability area, a single JSON file under `catalog/facets/`, identified by a dotted
  lowercase id such as `observability.health`. A facet contains one or more _checks_.
- **Profile.** A named set of facets, each at a level. Profiles `extend` other profiles, and `core`
  is implied for every project. Named in `catalog/profiles/`.
- **Manifest.** The per-project document `codwen.standard.json`. It is optional: without it the runner
  derives a profile from `codwen.project.json` and reports everything as `warn`.
- **Platform document.** `codwen.platform.json` is the second optional document: the product's shape as
  structured facts (what is public/private/individual, identity methods, roles, tenancy, domains,
  stores, routes). Several facets read it, so one file answers "who can see this screen", "which host
  serves the API" and "where is this published". Shape: `catalog/schema/platform.schema.json`.
- **Check type.** The declarative question a check asks (`file-exists`, `text-match`, `manual-attest`,
  ...). The runner implements the types; a facet never adds code.
- **Enforcement ladder.** `off` / `warn` / `new` / `error`. `warn` is the default and never changes
  the exit code.
- **Waiver.** A recorded, reasoned exemption for one check, optionally expiring on a date (`until`).
- **Attestation.** A human-confirmed fact (a record under `attestations`) that satisfies a
  `manual-attest` check a machine cannot verify.
- **Baseline / ratchet.** The frozen list of checks that were already failing when a project adopted
  the standard. With `enforce: "new"` only failures absent from the baseline block.
- **Finding.** One failed check inside a report: its id, message, fix and (with `--verbose`) evidence.

## Profiles

There are 8 profiles. `core` is added to every project; the rest come from the project kind
(`codwen.project.json` `kind`) or from `codwen.standard.json`. The "implied by kind" column is what
the runner derives when nothing is declared.

| profile   | title                | implied by kind          | adds facets (level)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | -------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`    | Core (every project) | every project            | `repo.hygiene` (core), `agent.knowledge` (core), `docs.truth` (core), `docs.freshness` (core), `product.model` (core), `test.strategy` (core), `security.baseline` (core), `release.ripple` (core), `config.env` (recommended), `stack.declared` (recommended), `versioning.policy` (recommended), `observability.health` (recommended), `observability.telemetry` (recommended), `legal.licensing` (recommended), `legal.baseline` (advanced)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `web`     | Web surface          | `site`, `product`, `app` | `web.app-shell` (core), `app.routes` (core), `brand.identity` (core), `ui.ux-contract` (core), `a11y.contract` (core), `ui.responsive` (recommended), `feedback.support` (recommended), `support.model` (recommended), `notifications.channels` (recommended), `privacy.consent` (recommended), `integrations.external` (recommended), `seo.technical` (recommended), `analytics.events` (recommended), `perf.budgets` (recommended), `i18n.locales` (recommended), `product.visibility` (recommended), `product.workflows` (recommended), `identity.auth` (recommended), `authz.roles` (recommended), `domains.registry` (recommended), `payments.billing` (advanced), `collab.model` (advanced), `features.registry` (advanced), `suite.model` (advanced), `infra.regions` (advanced), `security.abuse` (advanced), `libs.internal` (advanced), `seo.aeo` (advanced) |
| `service` | Backend service      | `service`, `product`     | `api.contract` (core), `observability.health` (core), `data.migrations` (recommended), `jobs.scheduling` (recommended), `identity.auth` (recommended), `authz.roles` (recommended), `tenancy.model` (recommended), `privacy.data` (recommended), `privacy.consent` (recommended), `product.visibility` (recommended), `domains.registry` (recommended), `integrations.external` (recommended), `notifications.channels` (recommended), `infra.regions` (recommended), `security.abuse` (recommended), `ops.backup` (recommended), `cost.model` (recommended), `payments.billing` (advanced), `audit.log` (advanced), `realtime.contract` (advanced), `features.registry` (advanced), `libs.internal` (advanced)                                                                                                                                                        |
| `desktop` | Desktop surface      | `app`                    | `platform.desktop` (core), `ui.ux-contract` (core), `distribution.stores` (recommended), `app.routes` (recommended), `platform.boundaries` (recommended), `identity.auth` (recommended), `i18n.locales` (recommended), `brand.identity` (recommended), `notifications.channels` (recommended), `privacy.consent` (recommended), `a11y.contract` (recommended), `ui.responsive` (recommended), `feedback.support` (recommended)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `mobile`  | Mobile surface       | `app`                    | `platform.mobile` (core), `distribution.stores` (core), `ui.ux-contract` (core), `a11y.contract` (recommended), `ui.responsive` (recommended), `feedback.support` (recommended), `app.routes` (recommended), `platform.boundaries` (recommended), `identity.auth` (recommended), `authz.roles` (recommended), `privacy.data` (recommended), `privacy.consent` (recommended), `i18n.locales` (recommended), `brand.identity` (recommended), `notifications.channels` (recommended), `analytics.events` (advanced), `payments.billing` (advanced)                                                                                                                                                                                                                                                                                                                        |
| `library` | Published library    | `library`                | `library.packaging` (core), `docs.truth` (core), `versioning.policy` (core), `distribution.stores` (recommended), `libs.internal` (advanced)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `cli`     | Command-line tool    | `tool`                   | `cli.contract` (core), `distribution.stores` (advanced)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `lab`     | Research lab         | `research`               | `research.hygiene` (core), `test.strategy` (recommended)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## The 60 facets, by category

The id prefix is the category. Run `codwen facets` for the live list, or `codwen explain <id>` for one
facet in full.

| category        | facets                                                       |
| --------------- | ------------------------------------------------------------ |
| `a11y`          | `a11y.contract`                                              |
| `agent`         | `agent.knowledge`                                            |
| `analytics`     | `analytics.events`                                           |
| `api`           | `api.contract`                                               |
| `app`           | `app.routes`                                                 |
| `audit`         | `audit.log`                                                  |
| `authz`         | `authz.roles`                                                |
| `brand`         | `brand.identity`                                             |
| `ci`            | `ci.performance`                                             |
| `cli`           | `cli.contract`                                               |
| `collab`        | `collab.model`                                               |
| `config`        | `config.env`                                                 |
| `cost`          | `cost.model`                                                 |
| `data`          | `data.migrations`                                            |
| `distribution`  | `distribution.stores`                                        |
| `docs`          | `docs.freshness`, `docs.truth`                               |
| `domains`       | `domains.registry`                                           |
| `features`      | `features.registry`                                          |
| `feedback`      | `feedback.support`                                           |
| `i18n`          | `i18n.locales`                                               |
| `identity`      | `identity.auth`                                              |
| `infra`         | `infra.regions`                                              |
| `integrations`  | `integrations.external`                                      |
| `jobs`          | `jobs.scheduling`                                            |
| `legal`         | `legal.baseline`, `legal.licensing`                          |
| `libs`          | `libs.internal`                                              |
| `library`       | `library.packaging`                                          |
| `notifications` | `notifications.channels`                                     |
| `observability` | `observability.health`, `observability.telemetry`            |
| `ops`           | `ops.backup`                                                 |
| `payments`      | `payments.billing`                                           |
| `perf`          | `perf.budgets`                                               |
| `platform`      | `platform.boundaries`, `platform.desktop`, `platform.mobile` |
| `privacy`       | `privacy.consent`, `privacy.data`                            |
| `product`       | `product.model`, `product.visibility`, `product.workflows`   |
| `realtime`      | `realtime.contract`                                          |
| `release`       | `release.ripple`                                             |
| `repo`          | `repo.hygiene`                                               |
| `research`      | `research.hygiene`                                           |
| `security`      | `security.abuse`, `security.baseline`                        |
| `seo`           | `seo.aeo`, `seo.technical`                                   |
| `stack`         | `stack.declared`                                             |
| `suite`         | `suite.model`                                                |
| `support`       | `support.model`                                              |
| `tenancy`       | `tenancy.model`                                              |
| `test`          | `test.strategy`                                              |
| `ui`            | `ui.responsive`, `ui.ux-contract`                            |
| `versioning`    | `versioning.policy`                                          |
| `web`           | `web.app-shell`                                              |

## CLI

| command                                      | what it does                                                                            |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| `codwen check`                               | report the facets this project is missing (warn only)                                   |
| `codwen facets`                              | list every facet in the catalog (`--json` for the raw array)                            |
| `codwen explain <facet>`                     | one facet in full: checks, why, fix, docs, scaffold                                     |
| `codwen validate`                            | validate the catalog and this project's document                                        |
| `codwen init`                                | print a `codwen.standard.json` for this project (`--write` to create it)                |
| `codwen apply [--facet id]`                  | scaffold the files a missing check needs (`--write` to create them; dry run by default) |
| `codwen issues [--dry-run]`                  | one GitHub issue per missing facet, idempotent by a marker line in the body             |
| `codwen perf [--json] [--update] [--strict]` | gate/hook timings vs baseline (`--update` records, `--strict` fails on a regression)    |
| `codwen mcp`                                 | run the MCP server on stdio, so an agent gets the catalog and the verdict as tools      |
| `codwen dead-probes --repos <dir>...`        | audit the CATALOG itself: checks no repository can satisfy (`--min-roots` floor)        |
| `codwen track <cmd> ...`                     | the append-only ledger: record tracker state in `*.ledger.jsonl`, regenerate CSV/MD     |
| `codwen handoff <cmd> ...`                   | the same ledger, for handoffs (`docs/HANDOFFS.ledger.jsonl`)                            |
| `codwen memory <cmd> ...`                    | the same ledger, for shared memory notes                                                |
| `codwen version`                             | print the package version                                                               |
| `codwen help`                                | the built-in usage text                                                                 |

Flags read by `codwen check`:

| flag                                    | effect                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `--json`                                | machine-readable report (agents, dashboards)                                     |
| `--md`                                  | markdown report (a PR comment)                                                   |
| `--quiet`                               | one-line verdict                                                                 |
| `--deep`                                | also run the script and live-probe checks, and remove the scan caps              |
| `--changed`                             | only facets the changed files can affect (`--base REF` to compare against a ref) |
| `--facet <id>`                          | restrict to one or more facets (repeatable)                                      |
| `--level core\|recommended\|advanced`   | only facets at or above this level                                               |
| `--strict`                              | treat warnings as failures (CI only)                                             |
| `--report <file>`                       | write the JSON report to a file                                                  |
| `--update-baseline`                     | record current failures as the ratchet baseline (`--write` to persist)           |
| `--write-baseline`                      | store the bare list of current failures and report resolved ones                 |
| `--root <dir>`                          | the repository to check (default: the working directory)                         |
| `--profile <name>` / `--surface <name>` | override the derived profiles / surfaces                                         |
| `--catalog <dir>`                       | use a different catalog directory                                                |
| `--timing`                              | print a per-facet timing breakdown                                               |
| `--verbose`                             | also print passing checks and evidence                                           |

`--all` includes the facets that do not apply to this project (a library has no routes, a CLI no tenancy),
so their non-applicability is visible and explicit instead of silently absent.

### `codwen dead-probes` — auditing the catalog itself

A check that no repository can ever satisfy is worse than no check: it fails forever, or it reports a
pass it did not verify. This verb asks the catalogue the question the runner asks a project, but across
several repositories at once, and reports two classes:

- **DEAD** — a `file-exists` glob that matched nothing in any of the repositories.
- **DEAD-TEXT** — a `text-match` regex that matched nothing in any of them: a detector that can never fire.

Measured over 16 repositories on this machine (2026-11-30): 117 `file-exists` checks → **DEAD 3**
(`brand.identity#icon-sizes-gate`, `notifications.channels#templates`,
`release.provenance#provenance-script` — all three correct negatives: no template exists anywhere, and
the scaffolded script has simply not been adopted), and 141 `text-match` checks → **DEAD-TEXT 3**
(`brand.identity#brand-book-imagery`, `#brand-book-usage-policy`, `#brand-book-placement`).

Two answers it refuses to give:

- **Fewer than `--min-roots` repositories (default 2) is REFUSED, exit 2.** With one repository, "no
  pattern matches anywhere" and "this repository does not have the thing" are the same observation — a
  one-root run reported 17 DEAD checks that meant nothing. `--min-roots 1` asks the one-repository
  question deliberately.
- **A truncated scan, and a silent `mode: "none"` check, are UNPROVEN, never DEAD.** A `none` check
  passes precisely by matching nothing, so a quiet one says "this guard detects nothing here", which
  cannot be told apart from "there is nothing to detect". Both are listed with their reason, and `--deep`
  is how you settle the truncated ones.

Exit code: `1` when a check is dead, `2` when refused or given bad input, `0` when the catalogue is clean.
Never widen a check to make a finding go away: fix the pattern, or delete the check.

## What it deliberately does NOT do

- **It does not run the project's build or tests.** Every check is a declarative question about files,
  text, JSON or a declared dependency. The only checks that spawn a process (`custom-script`) or touch
  the network (`http-probe`) are gated behind `--deep`.
- **It does not block by default.** `warn` never changes the exit code. Only a facet set to
  `enforce: "error"` (or `new`, for failures not in the baseline) makes a finding blocking, and
  `--strict` is the one CI-only switch that turns warnings into failures.
- **It does not invent legal text.** `legal.baseline` reports whether the artifacts exist and points at
  the docs; it never authorizes wording.
- **Truncation is reported as INFO, not PASS.** When a text scan hits a cap (see `docs/perf.md`) and the
  answer would be a pass, the runner says the scan was inconclusive and tells you to re-run with
  `--deep`, instead of claiming a fact it did not verify.

## Docs

- `docs/adopting.md` - adopt the standard in an existing repository, in three steps.
- `docs/architecture.md` - the data flow, the enforcement ladder, the ratchet and the check-type registry.
- `docs/writing-a-facet.md` - add a capability as a new JSON file.
- `docs/escalations.md` - move a project from advisory to enforcing.
- `docs/perf.md` - the measured performance and why it is fast.
