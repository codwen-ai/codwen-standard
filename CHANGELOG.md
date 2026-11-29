# Changelog

All notable changes to the Codwen Standard are recorded here. The project adheres to Semantic
Versioning for the package, and the catalog carries its own `catalogVersion` (which moves a facet at
a time and is what a project pins in `codwen.standard.json`).

## 1.2.0 - 2026-11-29

### Added

- The full facet catalog: **59 facets** across 43 categories, covering repository hygiene, agent
  knowledge, documentation and freshness, testing, security (baseline + abuse/rate limiting), release
  and versioning, configuration, stack declaration, observability (health + telemetry), legal
  (baseline + licensing), web shell, routes, UI/UX contract, accessibility, responsive layout,
  feedback and support, notifications, SEO (technical + answer engines), analytics, performance
  budgets, API contract, data migrations, jobs, mobile, desktop, platform boundaries, product model
  and visibility, workflows, collaboration, privacy (data + consent), identity, authorization,
  tenancy, domains, distribution/stores, payments, features registry, internal libraries, suite model,
  external integrations, infrastructure regions, audit trail, backup/recovery, realtime, and cost.
- The second per-project document **`codwen.platform.json`** (schema, template, docs): the product's
  shape as structured facts (surface visibility and data classification, identity methods and
  providers, roles and screen access, tenancy and isolation, domains and their purpose, stores, routes).
- The check engine (`src/checks.mjs`, 10 declarative check types), the planner and enforcement ladder
  (`src/run.mjs`), the report renderers, the ratchet (`src/ratchet.mjs`), and the catalog loader and
  validator (`src/catalog.mjs`).
- The CLI: `check` (`--json --md --quiet --deep --changed --facet --level --all --strict --timing
  --report --update-baseline --write-baseline`), `facets`, `explain`, `validate`, `init`, `apply`,
  `issues`, `mcp`, `version`, `help`.
- An MCP server (stdio) exposing `standard_check`, `standard_list_facets`, `standard_explain` and
  `standard_fix_tips` so an agent reads the catalog and the verdict as tools.
- `codwen apply <facet>` scaffolds the files a missing check needs, from `templates/`, and never
  overwrites an existing file.
- `codwen issues` opens/refreshes one idempotent GitHub issue per missing facet.
- A test suite (`node --test`, 64 tests) with a real 150-file truncation fixture and a mutation note
  per property.
- Adoption artefacts: a warn-only CI workflow and a VS Code `tasks.json`.

### Security

- The `templates/LICENSE` scaffold is a **proprietary-safe placeholder** ("All rights reserved"), not
  an MIT grant, so applying the standard can never open-source a private repository by accident.

### Performance

- The file list is built once with a parallel walk (concurrency 24); patterns are matched in memory
  with a basename/extension index and a literal-path fast path. Measured: an 85 748-file monorepo in
  ~2.4-4.5 s, a typical repository in well under 200 ms; `--changed` narrows it further.

### Notes

- Nothing blocks by default: `warn` never changes the exit code. Only an explicit per-facet
  `enforce: "error"` / `"new"`, or `--strict`, makes a finding blocking.
- A truncated scan is reported as `INFO` (inconclusive), never as `PASS` - a check never claims a fact
  it did not verify.
