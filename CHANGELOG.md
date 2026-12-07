# Changelog

All notable changes to the Codwen Standard are recorded here. The project adheres to Semantic
Versioning for the package, and the catalog carries its own `catalogVersion` (which moves a facet at
a time and is what a project pins in `codwen.standard.json`).

## 1.9.0 - 2026-12-07

### Added

- **`codwen rename`** - rename/rebrand as code: one `.rename/<id>.json` manifest drives
  `census` -> `plan` -> `apply` -> `regen` -> `gate`, with the display/ident/record/generated
  classifier and a shrink-only display ratchet (a term that reappears in display copy fails the gate).

- `ai-model`, `ai-training` and `ai-compute` profiles (catalog 1.9.0) and the `training.launch`
  corpus-licence gate (`CX-TLN-001`/`CX-TLN-002`): a training launch whose corpus has no accepted
  licence is refused.
- `compute.independence`, `compute.energy` and `compute.portability` (the core of `ai-compute`) now
  reference the Codwen reference instruments in their `docs`: the CDI scanner
  (`scripts/audit/nvidia-independence.mjs`, `gate:compute-independence`), energy per correct task
  (`scripts/eval/energy/per-task.mjs`) and the per-domain cognitive ratchet
  (`scripts/eval/kodwen-cognitive-ratchet.mjs`).
- `eachInSet` takes `ignoreCase: true` (trimmed, lower-cased comparison). `training.launch` 1.1.0
  uses it and accepts the classes of the Codwen corpus licence policy (`cc-by-3.0`, `cc-by-sa-3.0`,
  `public-domain`, `arxiv-metadata`, `openalex-metadata`), so the gate extends that policy to the
  launch instead of contradicting it; its prohibited classes stay refused.

## 1.8.1 - 2026-12-01

### Fixed

- The generated Markdown view is now written in the shape a Markdown formatter (prettier) produces:
  every cell padded to its column's width, and the delimiter row exactly that wide, from one shared
  `table()` helper (`src/markdown.mjs`) used by the ledger view, the conformance report and the issue
  bodies. A repository whose pre-commit runs prettier used to rewrite the generated view, so a fresh
  fold no longer matched the committed file and the commit was refused - measured 2026-12-01 in a
  consuming repository, where the ledger tool's own commit was blocked until the view was formatted by
  hand. Shipping it lets every consumer drop the manual `prettier --write` and the large diff it left
  after each write.

## 1.8.0 - 2026-12-01

### Added

- **Stable machine codes and explicit suppression** (generic for every facet, in the runner):
  - every finding now carries a code `CX-<NS>-<NNN>` (`src/suppress.mjs`), declared per check
    (`"code"`) or derived deterministically from `<facetId>#<checkId>`. `codwen validate` refuses a
    catalog where two checks share a code.
  - a finding may be suppressed by a reasoned marker in the target repo: `codwen.standard.json` ->
    `suppress: [{ code, reason }]`, or an inline comment `codwen-standard: allow CX-ENV-001 -- why`.
    A suppression turns a finding into a reported `suppressed` result - it is never hidden - and it
    never blocks.
  - a suppression with no reason (`CX-SUP-001`), an unknown code (`CX-SUP-003`), a malformed marker
    (`CX-SUP-004`) or a **non-suppressible** code (`CX-SUP-002`) is itself a finding, reported under
    the engine facet `standard.suppression` and counted as `invalid-suppression`.
  - a facet or check may declare `"suppressible": false`; `security.baseline` and `security.abuse`
    ship non-suppressible. The report summary counts `suppressed`; the human report/verdict print it.
- **Staged rollout (canary) in `ops.rollout`**: a vendor-neutral `codwen.rollout.json` declares the
  traffic stages, per-stage dwell time, the auto-promote/auto-revert criteria and the revert path.
  `rollout-plan-declared` (`CX-ROL-007`) reports a missing plan; `rollout-plan-valid` (`CX-ROL-008`)
  validates it (stages monotonic to 100%, dwell present, promote+revert criteria present, revert path
  named). A `codwen.rollout.json` template and `catalog/schema/rollout.schema.json` ship with it.
- New generic check type **`json-rules`**: validate the shape of a JSON declaration with a small
  vendor-neutral rule set (`required`, `arrayMin`, `monotonic`, `lastEquals`, `eachHas`, `anyPresent`),
  so a facet validates a document without new runner code.
- Docs: `docs/suppression-and-codes.md` and `docs/rollout-canary.md`.

### Notes

- `release.environment` (`CX-ENV-001..004`) and `release.environment-parity` (`CX-ENV-011..012`) gained
  explicit codes; the environment facets keep the vocabulary and the rollout plan owns the traffic.

## 1.7.0 - 2026-11-30

### Added

- The rest of the ledger toolkit, on top of the 1.6.0 core:
  - `codwen compact` (`src/compact.mjs`) - folds a ledger's old records into one
    `snapshot` record so the file stays bounded while the tail stays append-only; the
    fold is unchanged (the engine now understands the `snapshot` op).
  - `codwen task claim|next|release|block|done|list` (`src/task.mjs`) - a claimable
    work queue over a ledger, with TTL expiry, **no lock and no database**; `next`
    skips an item with an open dependency.
  - `codwen doctor` (`src/doctor.mjs`) - a fleet view: every repo's ledgers, their
    counts and every finding (stale view, malformed line, torn record, open dep).
  - `codwen sign keygen|sign|verify` (`src/sign.mjs`) - detached ed25519 signatures
    over records, with `node:crypto` only.
  - `codwen sync` (`src/github-sync.mjs`) - a two-way, idempotent ledger <-> GitHub
    Issues sync (marker line in the body); no-ops cleanly with no token.
  - `codwen decision add` - decisions as a first-class ledger kind.
  - `scripts/codwen.mjs` (a full CLI shim, every subcommand) and
    `scripts/check-ledger.mjs` (the view-integrity gate) generated by `track init`.
- Read-only SDKs: `sdk/ts` (`@codwen/ledger`) and `sdk/python` (`codwen-ledger`).
- **`codwen dead-probes` now audits the whole catalogue**, not only `file-exists` checks: `text-match`
  regexes that match nothing anywhere (`DEAD-TEXT`), manifest checks nobody has adopted (`UNADOPTED`)
  with the `NEAR-MISS` defect class (the same tokens in another order, e.g. a repository's `check:brand`
  where the check asks for `brand:check`), `--repos-file` so a fleet list is one argument instead of
  sixteen, `--fail-on dead,dead-text,unproven` for which class makes it exit 1, and `--history` /
  `--record` so a dead check is dated ("since <date>") instead of only reported. The `--json` shape is
  documented as a contract in `docs/architecture.md`.
- `codwen fleet --catalog-health`: the fleet push carries the catalogue's own health as one reserved
  `__catalog__` row, so a panel can show it beside the fleet's. It rides as a row rather than a new
  top-level field because the ingest schema is closed - an unknown key is dropped in silence and adding
  one would need a migration - and it is opt-in because it is a second scan over the same roots.

### Fixed

- Three `brand.identity` checks (`brand-book-imagery`, `brand-book-usage-policy`,
  `brand-book-placement`) could never fire — they matched nothing in any of the 16 repositories while
  the artefacts existed: brivio keeps the book at `docs/brand/README.md` (outside `brand/**/*.md`), mmo
  at a root `TRADEMARKS.md`, caelia writes "Trade-mark" (which `\btrademark\b` misses), and the fleet
  documents placement as "Clear space & minimum sizes". Fixed with `**/brand/**/*.md`,
  `**/TRADEMARK*.md`, `\btrade[- ]?mark\b` and `[Mm]inimum size|clear space`, each verified firing on
  the real files; the fleet audit now reports 0 dead regexes where it reported 3.

### Notes

- The source of truth stays the `*.ledger.jsonl` file in git; every one of the above
  is a tool over it, never a second store.

## 1.6.0 - 2026-11-30

### Added

- **The Codwen Ledger**: an append-only, git-native record log for the state agents must not lose
  (work trackers, handoffs, memory notes). A `*.ledger.jsonl` file is the source of truth; each change
  is one JSON record on its own line, keyed by a ULID; git merges two appends with the built-in `union`
  driver, so several agents write with no lock, no queue and no lost update. A deterministic fold turns
  the log into the current state and the CSV/Markdown people read are GENERATED from it - a hand-edited
  view fails the check. New commands: `codwen track|handoff|memory init add set note close reopen drop
claim release list show view check status`, and `codwen track init` writes `.agentq/ledgers.json`, the
  `.gitattributes` union rule and a dependency-free `scripts/<kind>.mjs` shim that runs in any clone.
- The facet `tracker.ledger` (in the `core` profile): a repository that carries a ledger must declare
  its path/views, pin the union merge, and fold cleanly.
- `catalog/schema/ledger.schema.json`: the record, view, ledger and registry shapes.
- `docs/ledger.md`: the format in full.

### Changed

- The package is now open source under **Apache-2.0** (was UNLICENSED). `LICENSE` carries the full text
  and `package.json` sets the SPDX identifier.

## 1.5.3 - 2026-11-30

### Fixed

- `data.migrations#migration-journal` could never match the layout this fleet uses. Eight of seventeen
  repositories keep the journal at `<x>/drizzle/meta/_journal.json` (codai `packages/db/drizzle/meta/`,
  brivio `drizzle/meta/`, mmo `apps/web/drizzle/meta/`), and the list offered
  `**/migrations/meta/_journal.json` plus `**/journal.json` — the second requires the basename to be
  exactly `journal.json`, so a file named `_journal.json` matched nothing and the check reported "no
  migration journal" for every repository that had one.
- `cost.model#cost-declared` matched none of them either: the basename had to start with `cost`, while the
  only cost record in the fleet is `docs/business/research/R11-inference-costs-margin.md`, with the word in
  the middle.
- `privacy.data#subprocessors` accepted a record only under `docs/`, or as a `.md`; an application that
  keeps it in code (`apps/web/lib/legal/subprocessors.ts`, imported by `dpa.ts` and published at
  codai.ro/subprocessors) was reported missing.

### Added

- `codwen dead-probes --repos <dir> [--repos <dir> ...] [--min-roots <n>] [--deep] [--json]`: audits the
  catalog against real repositories — every `file-exists` check AND every `text-match` regex. A DEAD check
  matched nothing anywhere and can never be closed; a
  PARTIAL one has a pattern that matched nothing anywhere, which is expected when the list offers
  alternatives for other ecosystems and is therefore a decision, not an automatic defect. Exits 1 when at
  least one check is DEAD. It is what found the three fixes above (5 DEAD before, 3 after; the remaining
  three are correct negatives: no email templates anywhere and the facet declares no scaffold, no icon-size
  gate, and the prescribed `scripts/verify-provenance.mjs` which this package ships and nobody has adopted).
  The text half adds a second class of detector that can never fire: over the same 16 repositories, 141
  `text-match` checks yielded 3 DEAD-TEXT patterns (`brand.identity#brand-book-imagery`,
  `#brand-book-usage-policy`, `#brand-book-placement`). Fewer than `--min-roots` repositories (2 by
  default) is refused with exit 2, because one repository cannot tell "dead everywhere" from "absent
  here" — a one-root run printed 17 DEAD checks that meant nothing. A truncated scan, and a silent
  `mode: "none"` check (which passes BY matching nothing), are reported as UNPROVEN and never as DEAD;
  `--deep` is how the truncated ones are settled.

## 1.5.2 - 2026-11-30

### Added

- `codwen fleet --push` now reports **what broke** as well as what was stored: the ingest endpoint
  answers with the facets that were passing in the previous push and are failing in this one, and the
  CLI prints them on stderr (`BROKE <repo>: <facet> (severity)`). A patch, not a minor: the reply is
  optional, so a push to an endpoint that does not send it behaves exactly as before. The panel leads
  with the same list, because the standard is warn-only — most repositories are red while they are being
  onboarded, and "red" alone is not news, while a facet that just broke is.

## 1.5.1 - 2026-11-29

### Added

- `codwen fleet --repos <dir> …`: one verdict per repository in one document — the counts and the
  missing facets, worst severity first — as JSON (the default, for a dashboard) or `--md` (a table for a
  job summary or a static page). It runs in-process, so seventeen repositories cost one Node start. The
  first version of this logic was a PowerShell script that shelled out per repository; it could not be
  tested, lost its counters to a wrong regex, and twice swept zero repositories while reporting success.
- `codwen fleet --html`: the same fleet as ONE self-contained page — no stylesheet, font, image or
  script to fetch, so it works offline, from a file, behind a strict CSP, and opening it tells no third
  party anything about a private repository. Every interpolated value is escaped (a repository name or a
  check message is data), the table has column and row headers plus a caption, it follows the OS
  colour scheme, and it scrolls inside its own box on a narrow screen instead of clipping the columns.
- This repository now onboards ITSELF: `codwen.standard.json` (profile `library`), which makes its own
  fleet row truthful instead of "not onboarded".
- `codwen fleet --push [url]` (with `--token` or `CODAI_API_KEY`): POSTs the same document to the fleet
  panel — `POST /v1/standard/push`, the gateway route that stores one verdict per repository — so the
  page a person reads and the numbers an agent reads come from one collection. The push is the LAST step
  and reports on stderr, so `codwen fleet --html > page.html --push` still writes a clean document; a
  non-2xx THROWS (a failed push must never look like a success, or the panel shows a stale fleet as
  current), the URL must be http(s), and the key is required — checked before anything is sent.
- `SECURITY.md`: a private reporting path, and what the tool does with the machine it runs on.

### Fixed

- **`catalog/schema/standard.schema.json` shipped unparseable for two versions**: an inserted `perf`
  block left the object unterminated, so every consumer of the schema (editors, validators, agents) got
  nothing. `codwen validate` never read these files, so nothing noticed. Repaired, and a guard test now
  parses every shipped schema and asserts the fields the tool actually writes are described.
- `codwen publish` **created a tag and a GitHub release for a version that was never published.** When
  npm's process is killed (`spawnSync` returns `status: null`) the driver read that as exit 0 and went on
  to tag; the registry then answered 404 for `@codwen/standard@1.5.0` while `v1.5.0` existed. An unknown
  exit code is now a failure, and the order is **publish → verify → tag → release**, so no claim is
  created before the registry confirms the artefact. The registry poll now allows six minutes, because
  the read replica lags a fresh publish by minutes (a two-minute window made a SUCCESSFUL publish report
  `remote ?`).

## 1.5.0 - 2026-11-29

### Added

- Facet `release.provenance` (**61 facets**): is what you say you shipped actually what shipped? A
  release script (`templates/scripts/verify-provenance.mjs`) packs the TAGGED commit, reads the
  registry's `dist.shasum` and refuses a version that is not tagged, not released, or published as a
  different tarball. Wired into the `library` and `cli` profiles, and this repository runs its own copy
  of the script (a drift test keeps the two byte-identical).

### Fixed

- **Four shipped checks could never pass, or could only pass by luck**, which made `codwen issues` file
  findings that no fix could close. Found by auditing every `text-match` pattern in the catalog:
  - `app.routes.json` `route-guard` wrote `[[(]auth[])]`; `[]` is an EMPTY character class in
    JavaScript, so the `)` was unmatched and the pattern never compiled. Now `[\\(\\[]auth[\\])]`.
  - `release.provenance` used `(?m)`, a PCRE/Python inline-flag group that JavaScript rejects.
  - `repo.hygiene` `gitignore-covers-env` and `security.baseline` `gitignore-env` anchored with `^` and
    no multiline flag, so a `.env` line anywhere but line 1 was invisible. Both now carry `"flags": "m"`.
- `text-match` **ignored `file`**, so a check that read "CHANGELOG.md" scanned the entire tree (and could
  be satisfied by a decoy in another directory). `file` and `globs` are now both honoured.
- `text-match` gained a `flags` field, so `m` (and the rest) are expressible without PCRE syntax.
- `codwen validate` now refuses a `text-match` pattern that does not compile, a `flags` value that is not
  a JavaScript flag string, and a profile entry whose level is not `core`/`recommended`/`advanced`.
- A profile facet entry written as `{ "level": "recommended" }` reached the report as an object: it
  printed as `[[object Object]/medium]`, `order[object]` was `undefined` so the entry could never win the
  "higher level wins" merge, and `LEVELS.indexOf(object)` was -1 so the level filter never excluded it.
  The entry is now normalised to its level string in one place.
- `docs/writing-a-facet.md` documents `file`, `globs` and `flags`, including why `(?m)` is wrong here.

## Catalog 1.5.0 - 2026-11-29

### Added

- `brand.identity` **1.2.0 -> 1.3.0**, now **21 checks**: `icon-sizes-gate`. Nothing in a normal brand
  pipeline catches a generated icon that is the wrong SIZE — the file is present, the sync `--check` is
  green because the surface copy equals the generated file, and the generator is deterministic. Only the
  pixel count is wrong, and the OS then upscales a 32 px layer into a 96 px slot: soft on screen,
  invisible in a diff. The check also asserts the exact layer set of every `.ico` (a missing layer is
  the same defect as a wrong one).
- `templates/brand/scripts/icon-sizes.mjs` — the gate itself, scaffolded with the check and ready to
  adopt: it derives the expected size from each generated file's NAME, so a new size never needs an
  edit, and it skips a name that carries no size rather than guessing. Two tables are meant to be
  edited per pack (`ICO_LAYERS` for the `.ico` layer sets, `FIXED` for role-named assets such as the
  Open Graph card and the Apple touch icon).

## Catalog 1.4.0 - 2026-11-29

### Added

- `brand.identity` **1.1.0 -> 1.2.0**, now **20 checks**. The two new ones close the gaps a real pack
  left behind:
  - `brand-fonts-licence` — the brand pack must own the licence of the type it is set in
    (`brand/fonts/`), not just reference a font some surface vendored. A font and its licence live in
    six directories and drift; the licence follows the same sync-and-gate path as the icons.
  - `brand-book-icon-sizes` — the brand book must state which icon size each platform actually asks
    for (Windows Shell and the MSIX AppList, the Android densities, iOS, the web favicon). An icon set
    missing a size is upscaled by the OS and looks soft, and nothing else catches it: every file is
    present, it is simply the wrong size.
- `templates/brand/fonts/README.md` — the font contract the new check scaffolds: the family/weight
  table, the licence, the five rules (one master per licence, never drop a copyright line, a subset
  carries the licence too, fallbacks are mandatory, a new family needs a licence before its first
  commit) and the per-surface table of where each copy lives.

## 1.4.0 - 2026-11-29

### Added

- `codwen publish`: the release driver. One clean **export** of HEAD goes through the whole pre-flight —
  the tests, the catalog validation, the tarball/bin gate, a secret scan, and a version that must not
  already be published — and only then does it publish to npm, create and push the tag, open the GitHub
  release from the CHANGELOG section, and check the registry's `dist.shasum` against the tarball it
  gated. A dry run by default; `--yes` performs it. The export is the point: `npm publish` packs the
  WORKING TREE, so uncommitted work rides into the tarball.
- `codwen issues --sync`: closes the issues whose facet passes now, so a fixed finding does not stay
  open forever. It reads the facets' own statuses and never the severity floor — a below-floor facet is
  still failing, and closing its issue would drop a real finding.
- `codwen issues --dry-run --duplicates`: reads the open issues back and reports every facet whose
  marker is filed twice, still writing nothing.
- `scripts/verify-pack.mjs`: packs the tarball and refuses a `bin` entry npm would strip. `npm pack
--dry-run` warns about nothing, so this is the only pre-publish signal for the defect that nearly
  shipped a package with no CLI.
- CI for this repository (`.github/workflows/ci.yml`): the tests, the catalog validation and the tarball
  gate on every push and pull request, with no install step, because the package has no dependencies.

### Fixed

- The reporter no longer abandons a run on one transient GitHub 5xx. Readable calls are retried with a
  backoff, a failed create is re-checked before it is recorded (the response may have been lost after
  GitHub accepted it), and a facet that still fails is reported per facet while the rest of the run
  continues. Measured: a single `HTTP 504` ended a sweep after five of seven facets.
- `npm view` output is parsed as JSON with a regex over the whole stream: npm's log lines share it, so
  "the last line" was an npm notice as often as the answer, and the already-published guard passed
  silently.
- The consumer workflow template moved to actions v7.

## 1.3.1 - 2026-11-29

### Fixed

- The issue reporter could file a **duplicate**. It looked a facet up with
  `gh issue list --search "<marker> in:body"`, and that endpoint is served from an eventually
  consistent search index: an issue opened three minutes earlier was invisible to the next run, which
  opened a byte-identical one (measured in mmo: #52 and #53). The lookup now lists the labelled open
  issues and matches the body marker client-side, from one definition (`facetMarker`) shared by the
  body writer and the lookup.
- A **second, narrower** duplicate window, found by measuring the replacement: `gh issue list` is a
  replica that needs about 7.5 s to show a freshly created issue
  (`node .copilot-tmp/measure-issue-list-lag.mjs`), so two runs seconds apart could each file the same
  facet. Two mitigations, both verified live:
  - a **blind-view guard**: when none of the run's markers is visible, the write pauses
    (`--settle-ms`, default 8000 ms, `0` disables) and lists once more before creating anything;
  - an **end-of-run reconcile**: the run re-lists when it finishes and closes any issue that shares a
    facet marker with another, keeping the lowest number.
    Live proof of the exact scenario (a create immediately followed by another create): before the fix it
    produced two issues (#67 and #68), after it produces one (`updated #70`, no duplicate).

## 1.3.0 - 2026-11-29

### Added

- Facet `ci.performance` (catalog **1.3.0**, **60 facets**): six checks for a fast feedback loop — hooks
  scoped to staged files, parallel hooks or gates, a remote build cache, affected-only CI, recorded gate
  timings, and a stated budget for the slowest gate.
- `codwen perf`: the timing surface. It resolves a repository's real hook surfaces (through
  `core.hooksPath`, `.husky`, `.githooks`, `tool/hooks/bin` and one level of delegate script) and reads the
  timings the repo already records (`docs/performance.md`'s `| gate | seconds |` table, or a gate runner's
  `gate-run: X took Ns` lines). `--update` records them in `codwen.standard.json` → `perf.baseline`; a gate
  that grows past `perf.tolerancePct` (default 25) is reported as a REGRESSION, and `--strict` exits 1.
- MCP tool `standard_perf` (five tools now): the hook facts and the gate table for a repository.
- Three check types: `hook-scoped` (which resolves the real hook surfaces rather than globbing
  `.husky/pre-commit`, so a `core.hooksPath`, a `.githooks` shell hook or a delegate script is found),
  `hook-timing` (timing evidence looks where the hook lives), and `cache-configured` (a cache inside a
  reusable workflow, or a deliberate cold run, is `info`, not a failure).
- `templates/docs/performance.md`: the per-repo budget policy, wired into the facet's scaffold.
- Docs: `docs/optimisation.md` (the measure-first method and the four levers) and
  `docs/performance-fleet-2026-11-29.md` (the measured snapshot across the active repositories).

### Fixed

- `readGitRemote` JSON-parsed a git config (it is INI), so it always returned `null` and the `issues`
  reporter silently reported "0 issues" on every repository. It now uses `git remote get-url` with an INI
  fallback that follows a `.git` FILE and its `commondir` (the linked-worktree layout).
- `gh issue create` fails when a label does not exist; the reporter now ensures its labels first.
- The `issues` CLI printed nothing on an `ok: false` run (an error looked like a clean result).
- `--dry-run` was inverted for `codwen issues`.
- The catalog validator now forbids a scaffold entry without `template`/`to`, and a template that does not
  exist.
- Packaging: `bin.codwen` carried a `./` prefix that npm 12 rejects (it stripped the entry, so a published
  tarball had no `codwen` executable) and `repository.url` pointed at a repository that is not this one.
  Both are corrected; `npm pack` now emits the bin entry and no `publish` warnings.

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
