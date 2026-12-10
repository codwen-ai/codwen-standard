# Working in this repository

This is `@codwen/standard` - the Codwen Standard runner. It is a small, dependency-free Node
package: a data catalog plus the code that executes it. Read this before changing anything.

## Verify in one command

```
node bin/codwen.mjs validate && node --test
```

`validate` checks the catalog and the project document; `node --test` runs the test suite (a bare
`node --test test/` does not expand a directory on Node 26 - use auto-discovery).
Run both before you call a change done, and show the output.

## Releasing

`node bin/codwen.mjs publish` is the dry run (export of HEAD, tests, validate, packing, secrets) and
`node bin/codwen.mjs publish --yes` is publish -> verify -> tag -> release. The last step needs an
identity that owns the `@codwen` scope, and only one of the two paths works on a machine that holds no
token: a local npm credential with publish rights on the scope, or a `v<version>` tag, which
`.github/workflows/publish.yml` reacts to and publishes through npm Trusted Publishing (OIDC, nothing
stored). The second needs a one-time entry on npmjs.com, in `@codwen/standard` -> Settings -> Trusted
Publisher, naming this repository and `publish.yml`; until it exists the publish step fails with npm's
own permission error, and the workflow header says so. Only `main` publishes: the workflow re-runs the
three gates and refuses a tag whose name does not match the version in `package.json`.

## Layout

- `package.json` - the manifest. `bin.codwen` points at `bin/codwen.mjs`.
- `bin/codwen.mjs` - the launcher, a one-liner around `../src/cli.mjs`.
- `src/` - the runner, one file per concern:
  - `cli.mjs` - argument parsing and every subcommand.
  - `run.mjs` - the planner and executor (which facets apply, enforcement, baseline).
  - `checks.mjs` - the check engine: the 10 check types, and the scan caps.
  - `manifest.mjs` - reading `codwen.project.json` and `codwen.standard.json`.
  - `catalog.mjs` - loading and validating the catalog.
  - `glob.mjs` - the fast, dependency-free globbing and the one parallel repository walk.
  - `fsread.mjs` - the shared, bounded file reader.
  - `ratchet.mjs` - the baseline (freeze the debt, never grow it).
  - `report.mjs` - the human, markdown and json renderers.
  - `index.mjs` - the public API; everything else is reached through it.
- `catalog/` - the data. `catalog.json` (the manifest), `facets/` (one JSON per facet),
  `profiles/` (one JSON per profile), `schema/` (the JSON Schemas).
- `docs/` - the documentation; start at `docs/README.md`.

## The rules

- **A new capability is a new JSON file under `catalog/facets/`, never a change to the runner.** The
  catalog is data; the runner only knows how to execute the check _types_. Adding a facet must not
  require touching `src/`. If you think you need new code, you almost always want an existing check
  type instead. The facet id is dotted lowercase (`category.name`); the category is the prefix.
- **A check must not claim a fact it did not verify.** If a scan is capped or inconclusive, report it
  as `info` and say so; never return a pass you did not earn. This is why a truncated `text-match`
  scan returns `info` with "inconclusive: scanned X of Y file(s); re-run with --deep".
- **Human-facing output is ASCII only.** No em-dash, no curly quotes, no non-ASCII glyphs in the human
  report, in `--md`, or in any message you write into a facet. Keep the terminal output identical on
  every platform and codepage.
- **Never let an error escape as a crash.** A check that throws is caught and reported as a failed
  check with the message; a missing config file degrades to a warning, not a stack trace.

## Adding a facet

1. Copy a facet under `catalog/facets/` that is close to what you want.
2. Give it a new dotted id, a `title`, a one-sentence `summary`, `appliesTo`, and its `checks`.
3. Add it to the profile(s) that should report it, in `catalog/profiles/*.json`.
4. Run `node bin/codwen.mjs validate`; fix anything it prints.
5. Run `node bin/codwen.mjs explain <your.id>` and `... facets` to see it rendered.

Full guide: `docs/writing-a-facet.md`. Schema: `catalog/schema/facet.schema.json`.
