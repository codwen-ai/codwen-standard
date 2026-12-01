# Machine codes and explicit suppression

Every finding the standard reports carries a **stable machine code**, and a project can
**suppress** a finding only by writing down a reason. Both are generic: they live in the
runner, so every facet - present and future - inherits them without any per-facet code.

## The code

A code looks like `CX-ENV-001`:

- `CX` - the Codwen prefix.
- `ENV` - the namespace, derived from the facet id (its last segment, uppercased, three
  characters).
- `001` - a number that identifies the check, derived deterministically from
  `<facetId>#<checkId>`.

A check may pin its own code with `"code": "CX-ENV-001"` in the facet JSON; otherwise the
runner derives one. Either way the code is **stable for a given catalog**, so a suppression,
a tracker row or a CI annotation written today still points at the same finding tomorrow.
`codwen validate` refuses a catalog where two checks would share a code - a code is an
identity, and an ambiguous one is worse than none.

Read the code off any run: `codwen check --json` carries `code` on every check, and the
human report prints it beside the check id.

## Suppressing a finding

There are two ways to suppress, and **both require a reason**.

1. **Repository-global**, in `codwen.standard.json`:

   ```json
   {
     "suppress": [
       { "code": "CX-ENV-003", "reason": "the badge lands with the design PR (tracked in #412)" }
     ]
   }
   ```

2. **File-scoped**, as a comment next to the offending file/line:

   ```ts
   // codwen-standard: allow CX-ENV-003 -- the badge lands with the design PR (tracked in #412)
   ```

   The marker is honoured when it sits in the same file as the finding, within a few lines
   of the reported line (the `.env`, `.gitignore`, YAML, script and source files a comment can
   live in). Several codes may share one marker: `allow CX-ROL-007, CX-ROL-008 -- reason`.

A suppression turns a `fail` (or an `info` note) into a reported **`suppressed`** result. It
is **never hidden**: the check keeps its id, code, message and the reason, and the summary
counts it:

```
pass 41 | fail 3 | info 2 | waived 1 | suppressed 1 | invalid-suppression 1 | ...
```

A suppressed finding never blocks. Suppression is not a waiver (a waiver is time-boxed config)
and not a baseline entry (a baseline freezes debt for `enforce: "new"`); it is an explicit,
reasoned acknowledgement.

## When a suppression is itself a finding

A suppression is held to the same standard as the code it hides. Any of these is reported
under the engine facet `standard.suppression` (and counted as `invalid-suppression` in the
summary):

| code         | meaning                                                                   |
| ------------ | ------------------------------------------------------------------------- |
| `CX-SUP-001` | a suppression with no reason (an empty `-- ` on the marker, or no `reason`) |
| `CX-SUP-002` | the target code is declared **non-suppressible**                           |
| `CX-SUP-003` | the target code is not defined by the catalog (a typo, or a retired check) |
| `CX-SUP-004` | the marker names no well-formed code                                       |

`CX-SUP-001` is the important one: it closes the loophole where a bare `allow` comment hides
a finding without saying why. An empty reason is not a suppression; it is a finding.

## Non-suppressible codes

A facet (or a single check) can refuse suppression:

```json
{ "id": "security.baseline", "suppressible": false, "checks": [ ... ] }
```

or per check with `"suppressible": false`. A suppression that targets such a code is **not
applied** - the finding stays - and the attempt is reported as `CX-SUP-002`. Use it for the
security- and privacy-critical facets, where the only honest resolution is a code or config
change, never a comment. `security.baseline` and `security.abuse` ship non-suppressible.
