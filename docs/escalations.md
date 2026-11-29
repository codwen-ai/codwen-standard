# Escalating from advisory to enforcing

The standard starts advisory: everything is a warning and nothing blocks. Escalation is a per-project
decision, recorded in a committed file, and taken one facet at a time. This page is the whole path from
"it reports things" to "it fails a build when something new breaks".

## The project document

The document is `codwen.standard.json`, at the project root. It is optional, and it is the only thing
that changes behaviour: with no document, a project is derived from `codwen.project.json` and every
facet is `warn`. Create one with:

```
codwen init --write
```

`init` refuses to overwrite an existing file. The shape (from `catalog/schema/standard.schema.json`):

```json
{
  "$schema": "https://standard.codwen.com/schema/codwen.standard.json",
  "standard": "^1.0.0",
  "profiles": ["core", "service"],
  "surfaces": ["service"],
  "off": [],
  "facets": {
    "observability.health": {
      "level": "core",
      "enforce": "new",
      "waivers": [
        {
          "check": "alerts-routed",
          "reason": "alert route lands with the alerting PR",
          "until": "2026-12-15"
        }
      ]
    }
  },
  "attestations": {},
  "baseline": {},
  "reporters": { "issues": { "enabled": false } }
}
```

Every key is optional. `profiles` overrides the profiles derived from the kind; `surfaces` overrides
the surfaces derived from the kind.

## Per-facet enforcement

Set `enforce` inside a facet entry. This is the escalation itself.

```json
"facets": {
  "test.strategy": { "enforce": "error" },
  "observability.health": { "enforce": "new" }
}
```

- `error` - every failure in the facet blocks. Use it for a facet you have fully satisfied and want
  protected.
- `new` - only failures **not** in the baseline block. Use it to adopt a facet that still has old debt.
- `warn` - report only. The default.
- `off` - do not report the facet (see "Silencing a facet" in `adopting.md`).

`level` can be set on the facet entry too, to override the profile's level for this project. To silence
one check inside a facet without turning the whole facet off, list it in the facet's `off` array:

```json
"facets": { "repo.hygiene": { "off": ["editorconfig"] } }
```

## Waivers

A waiver is a reasoned, ideally expiring, exemption for one check inside a facet.

```json
"facets": {
  "security.baseline": {
    "waivers": [
      { "check": "security-policy", "reason": "we use GitHub's private reporting", "by": "vladu", "until": "2027-01-31" }
    ]
  }
}
```

- `check` and `reason` are required; `by` and `until` are optional.
- While `until` is in the future (or absent), the check is reported as `waived` and never blocks.
- Once `until` is in the past the waiver is **expired**: the check is reported again, with the message
  "(waiver expired <date>)". Expired waivers are counted in the report summary as `expiredWaivers`.

A waiver is a promise with a date. Prefer a short `until` over none.

## Attestations

Some facts a machine cannot check. A `manual-attest` check passes when there is a record for its key
under `attestations`.

```json
"attestations": {
  "test.coverage": { "by": "vladu", "at": "2026-11-29", "note": "coverage reviewed in the 1.4 report" }
}
```

The default key for a `manual-attest` check is `<facetId>.<checkId>`; a facet may set its own `key`.
An attestation is a human statement, so it belongs in review: it is the one place where the standard
takes your word.

## The baseline workflow

The baseline freezes the failures a project already has, so `new` can tolerate them and block only the
rest. Record it once, after you have decided to enforce.

Dry run first, so you can read what would change:

```
codwen check --update-baseline
```

Then persist it:

```
codwen check --update-baseline --write
```

- `--update-baseline` **merges**: it adds the current failures and never removes an entry, and it keeps
  the baseline of facets this run did not cover (so a `--facet` or `--changed` run cannot erase debt).
- When you have actually fixed things and want the baseline to shrink, use `--write-baseline`
  (optionally with `--write`). It tightens the baseline to exactly the current failures and prints the
  resolved checks it dropped:

  ```
  resolved (can be dropped): observability.health.alerts-routed
  baseline updated with 12 check(s)
  ```

  Without `--write` both modes only print; nothing is written.

Both write into `codwen.standard.json` under `baseline`, and both need the document to exist - run
`codwen init --write` first.

## CI recipe

Run the standard in CI with `--strict` so warnings fail the build, and with `--json` so a job can read
the result:

```yaml
name: standard
on: [push, pull_request]
jobs:
  codwen-standard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<pinned-sha>
      - uses: actions/setup-node@<pinned-sha>
        with: { node-version: 22 }
      - run: npx @codwen/standard check --strict --json --report codwen-standard.json
```

`--strict` is the only thing that makes a `warn` facet fail the build, and it changes nothing on disk.
For a run that should fail only on new debt, do not use `--strict`; set `enforce: "new"` on the facets
you have adopted and let the baseline do the work.

To wire it into a gate chain (the same shape as the other `gate:*` scripts), add a script that calls
the check and exit with its code, and make it a member of the chain:

```json
"scripts": {
  "gate:codwen": "codwen check --strict"
}
```

Then call `pnpm gate:codwen` from the chain (or the CI workflow) alongside the other gates. Because the
check never runs a build, it adds milliseconds, not minutes, to the chain.

## Rolling it back

Escalation is reversible: set the facet back to `warn` (or add it to `off`), and remove its `enforce`
line. Nothing else needs to change, and no history is rewritten.
