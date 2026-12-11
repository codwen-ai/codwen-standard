# Docs

Index of the Codwen Standard documentation. They are listed in reading order (newest added last).

- `adopting.md` - adopt the standard in an existing repository, in three steps, with the exact
  commands and what the first report will look like.
- `architecture.md` - the data flow (catalog -> profile -> manifest -> plan -> checks -> report), the
  enforcement ladder, the ratchet, and the check-type registry.
- `writing-a-facet.md` - add a capability as a new JSON file under `catalog/facets/`, with a complete
  example facet that validates against the schema.
- `escalations.md` - move a project from advisory to enforcing: the `codwen.standard.json` shape,
  per-facet `enforce`, waivers, attestations, the baseline workflow and the CI recipe.
- `perf.md` - the measured performance and the design decisions (parallel walk, literal-path fast
  path, index, bounded reader, scan caps) that produce it.
- `platform-document.md` - `codwen.platform.json`, the product shape as structured facts
  (visibility, identity, roles, tenancy, domains, stores, routes) and which facets read it.
- `optimisation.md` - the standing brief for fast gates and hooks: measure first, then the four levers
  (remote cache, affected-only, staged scope, parallel), with the local-fast / CI-strict scale.
- `performance-fleet-2026-11-29.md` - the first measured snapshot of the `ci.performance` levers across
  the active repositories, with codai's gate profile and the open program.
- `suppression-and-codes.md` - the stable machine code every finding carries (`CX-<NS>-<NNN>`), and the
  two reasoned ways to suppress a finding inline or in `codwen.standard.json`, including when a
  suppression is itself a finding.
- `rollout-canary.md` - the vendor-neutral staged rollout plan (`codwen.rollout.json`): stages,
  dwell time, auto-promote/auto-revert criteria and the revert path, and the generic `json-rules`
  check type that validates it.
- `integrations/uvo.md` - how the independent UVO project (a Rust value protocol) adopts the
  Standard as a consumer: the onboarding contract, the facts it relies on, and the recorded decision
  that no new `uvo.declaration` facet is added now.

Start with `adopting.md` if you are wiring the standard into a project; start with `architecture.md`
if you are changing the runner or the catalog.
