# Architecture

The standard is a pipeline. Each stage is a module, and each stage only knows about the one before
it. That separation is what lets a project adopt slowly and what keeps the runner small.

```
catalog  ->  profile  ->  project manifest  ->  plan  ->  checks  ->  report
 (data)      (data)          (optional)         (run.mjs) (checks.mjs) (report.mjs)
```

## The six stages

1. **Catalog** (`src/catalog.mjs`, data under `catalog/`). `loadCatalog` reads `catalog.json`, globs
   `catalog/facets/*.json` and `catalog/profiles/*.json`, and sorts them by id. Each facet gets
   `__category` (the prefix before the dot). `validateCatalog` is the structural check used by
   `codwen validate`.
2. **Profile** (`src/catalog.mjs` `resolveProfile`, `src/manifest.mjs` `deriveProfiles`). A profile
   says which facets apply and at what level. Profiles `extend` others; `resolveProfile` flattens the
   chain and merges levels, keeping the higher one. `deriveProfiles` picks the profiles implied by a
   project `kind` when the project declares none.
3. **Project manifest** (`src/manifest.mjs` `loadProject`). Reads `codwen.project.json` (the existing
   projects-health contract; read-only here) and the optional `codwen.standard.json`. With no standard
   document the runner still works: it derives a profile from the kind and reports everything as
   `warn`. `core` is always added to the profile set.
4. **Plan** (`src/run.mjs` `runStandard`). Decides, for every facet: does it apply (kind and surface),
   is it filtered out by `--level` or `--changed`, is it `off`, is a check waived, and what is the
   effective enforcement. This is where the baseline and the exceptions are applied.
5. **Checks** (`src/checks.mjs` `runCheck`). Answers one declarative question per check using the
   repository file list and the shared reader. The fast types never spawn a process or touch the
   network; the deep types run only with `--deep`.
6. **Report** (`src/report.mjs`). Renders the same report object as human text (`renderHuman`),
   markdown (`renderMarkdown`), json (`renderJson`) or a one-line verdict (`renderVerdict`). Agents
   read the json; humans read the text.

The report object itself is described by `catalog/schema/report.schema.json`, and its `apiVersion` is
`standard.codwen.com/v1`.

## The enforcement ladder

Enforcement is per facet (with a per-check default of the facet level). It decides whether a failed
check changes the exit code. `warn` is the default and never blocks, which is the whole promise.

| enforce | where it is set                                | exit-code effect on a failure              | typical use                                                 |
| ------- | ---------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| `off`   | `facets.<id>.enforce` or the facet id in `off` | none; the facet is reported as `disabled`  | a facet the project deliberately does not want              |
| `warn`  | the default                                    | none; the finding is reported              | day one, and for every facet not yet reviewed               |
| `new`   | `facets.<id>.enforce`                          | blocks unless the check is in the baseline | an adopted facet: no new debt, tolerate the old             |
| `error` | `facets.<id>.enforce`                          | always blocks                              | a facet the project has fully satisfied and wants protected |

`--strict` (or `CODWEN_STANDARD_STRICT=1`) is the single switch that turns `warn` failures into
blocking ones for one run. It is meant for CI only; it changes no file and no default.

A `waived` check (a waiver that has not expired) is reported and never blocks. A waiver whose `until`
date is in the past is expired: the check is reported again with "(waiver expired <date>)".

## The ratchet

The baseline is what makes "warn by default" safe to tighten: it freezes the debt a project already
has so that only _new_ failures block.

- `baseline` is a map of facet id -> the check ids that were failing at adoption time.
- With `enforce: "new"`, a failure is blocking only when its check id is **not** in the baseline. This
  is the rule in one line: `new` = fail only failures absent from the baseline.
- `codwen check --update-baseline` merges the current failures into the baseline
  (`mergeBaseline`): it never removes an entry, and it keeps the baseline of a facet this (possibly
  partial) run did not cover.
- `codwen check --write-baseline` tightens the baseline to exactly the current failures
  (`tightenBaseline`) and prints the resolved checks it dropped, via `resolvedFailures`.
- Both write to `codwen.standard.json` through `writeBaseline`, which needs the manifest to exist
  (`codwen init` creates it). Without `--write` the change is a dry run.

The baseline only shrinks by hand: nothing in the runner removes an entry automatically, so a fix is
never silently un-fixed by an old baseline entry.

## Why the catalog is data and the runner is code

The catalog is JSON. Adding a capability is a new file under `catalog/facets/`; you never touch `src/`.
The runner implements only the check _types_ (the 10 questions below). This split has three effects:
the same catalog can be read by any language (a port re-implements the types, not the facets); a typo
in a facet is a validation error, not a code path; and the catalog can be versioned and pinned
independently of the runner. `catalog.json` carries `catalogVersion` (currently `1.1.0`), and the
runner reports `catalogDrift: true` when a project pins `standard` and the catalog does not satisfy it.

## The check-type registry

Every check is one of 10 types. `fast` means it answers from the file list and the bounded reader
without spawning anything; `deep` means it runs only with `--deep`.

| type             | arguments it reads                                            | fast or deep   | what it answers                                                                                               |
| ---------------- | ------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `file-exists`    | `anyOf`, `allOf`, `path`                                      | fast           | does at least one (`anyOf`) / every (`allOf`) glob match a file?                                              |
| `file-absent`    | `anyOf`, `path`                                               | fast           | is the glob matched by no file?                                                                               |
| `json-pointer`   | `file`, `pointer`, `exists`, `equals`, `matches`, `oneOf`     | fast           | does the JSON document have this value at this RFC 6901 pointer?                                              |
| `text-match`     | `globs`, `pattern`, `mode` (`any`/`all`/`none`), `minMatches` | fast (bounded) | does the text match, per mode? caps and truncation apply                                                      |
| `dep-present`    | `manifest`, `deps`                                            | fast           | is any of these dependencies declared (dependencies, devDependencies, peer, optional)?                        |
| `script-present` | `manifest`, `script`                                          | fast           | is this npm script declared?                                                                                  |
| `manifest-field` | `file`, `field`, `exists`, `equals`, `matches`, `oneOf`       | fast           | does this manifest field have the expected value? (same engine as `json-pointer`, defaults to `package.json`) |
| `manual-attest`  | `key` (default `<facetId>.<checkId>`)                         | fast           | has a human recorded an attestation with this key?                                                            |
| `custom-script`  | `cmd`, `expectExit`, `timeoutMs`                              | deep           | does this command exit with the expected code?                                                                |
| `http-probe`     | `url`, `method`, `status`                                     | deep           | does this endpoint answer the expected status?                                                                |

`custom-script` and `http-probe` return `skip` (not `fail`) when run without `--deep`, so a normal run
is silent about them rather than wrong.
