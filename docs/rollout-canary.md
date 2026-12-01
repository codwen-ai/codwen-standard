# Staged rollout (canary)

The `ops.rollout` facet has always asked for a clean-tree release, migrations before the
image, a 0%-traffic gate on the candidate's own URL, a promotion step and a written revert
path. The **staged rollout plan** closes the remaining gap: the trade-off between "ship
faster" and "do not break production" is a declared, reviewable plan - not a judgement call
made under pressure during an incident.

The plan is **vendor-neutral**. It names stages and thresholds; nothing in it names a cloud
provider. Your deploy script reads the plan, whatever the platform.

## The declaration

Commit one file at the repository root - `codwen.rollout.json` (also accepted:
`.codwen/rollout.json`, `deploy/rollout.json`, `ops/rollout.json`). `codwen apply ops.rollout`
scaffolds the template. Schema: `catalog/schema/rollout.schema.json`.

```json
{
  "stages": [
    { "percent": 5, "dwellMinutes": 15 },
    { "percent": 25, "dwellMinutes": 30 },
    { "percent": 50, "dwellMinutes": 30 },
    { "percent": 100, "dwellMinutes": 0 }
  ],
  "criteria": {
    "promote": { "errorRateBelow": 0.01, "latencyP95MsBelow": 800, "dwellMinutes": 15 },
    "revert": { "errorRateAbove": 0.05, "sloBreach": true }
  },
  "revert": {
    "command": "gcloud run services update-traffic svc --to-revisions PREV=100",
    "toRevision": "previous"
  }
}
```

## What the facet validates

`ops.rollout#rollout-plan-valid` (`CX-ROL-008`) runs a small, declarative rule set over the
plan - the first use of the generic `json-rules` check type. It fails the declaration, not
the release, when any of these is untrue:

- **`/stages` is present**, with at least two stages.
- **`percent` rises monotonically** and the **last stage is 100** - a plan that never reaches
  full traffic, or that goes backwards, is a typo that would strand a release.
- **each stage has a dwell time** (`dwellMinutes` / `dwellSeconds` / `dwell` / `minMinutes`) -
  a stage with no dwell is a stage that promotes instantly, which is not a canary.
- **`/criteria`, `/criteria/promote` and `/criteria/revert` are present** - both the
  auto-promote and the auto-revert criteria must be stated.
- **`/criteria/revert` carries at least one threshold** (`errorRateAbove`, `errorRate`,
  `sloBreach` or `threshold`).
- **a revert path is named** (`/revert/command`, `/revertCommand` or `/rollback/command`).

`ops.rollout#rollout-plan-declared` (`CX-ROL-007`) separately reports a repository that
declares no plan at all. Both are `warn`-by-default like everything else; a repository that
wants the plan protected sets `enforce: "error"` on `ops.rollout` in `codwen.standard.json`.

## The generic check type behind it

`json-rules` validates the shape of any JSON declaration with a vendor-neutral rule
vocabulary, so a facet validates a document without new runner code:

| rule         | reads                              | answers                                                   |
| ------------ | ---------------------------------- | --------------------------------------------------------- |
| `required`   | `pointer`                          | the pointer is present and not empty                      |
| `arrayMin`   | `pointer`, `min`                   | the array has at least `min` items                        |
| `monotonic`  | `pointer`, `key?`, `direction`, `strict?` | the numbers (or `item[key]`) run strictly up/down  |
| `lastEquals` | `pointer`, `key?`, `value`         | the last element equals `value`                           |
| `eachHas`    | `pointer`, `keys`, `requireAll?`   | every item has all / at least one of `keys`               |
| `anyPresent` | `pointers`                         | at least one of the pointers is present                   |

A missing declaration file is `info` (the sibling `file-exists` check reports the absence); a
declaration that exists but breaks a rule is a `fail` naming the file.

## Keeping it consistent with the environment facets

`release.environment` (`CX-ENV-001..004`) and `release.environment-parity`
(`CX-ENV-011..012`) still own the environment **vocabulary** (dev | canary | beta | prod); the
rollout plan owns the **traffic** staged through the environments. The two do not overlap: the
badge says which build you are looking at, the plan says how much of the fleet a build reaches
and when it is pulled back. Both use the same machine-code scheme, so a suppression or a tracker
row reads the same way across them.
