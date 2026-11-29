# Writing a facet

A facet is one JSON file under `catalog/facets/`. Adding a capability is _only_ that: a new file. The
runner already knows how to execute every check type, so you never edit `src/` to add a facet.

## The rules

- **Name it `category.name`, dotted and lowercase.** The pattern is `^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$`.
  The part before the dot is the category and becomes the grouping in `codwen facets`; the part after
  is the capability. Use an existing category (`web`, `service`, `repo`, `ui`, `observability`, ...)
  when one fits, so the catalog stays grouped.
- **Pick a level and a severity, and they are not the same thing.**
  - `level` is how essential the facet is: `core` (every project of its kind should have it),
    `recommended` (most should), `advanced` (nice to have, or hard). The profile sets the level when
    it names the facet; `core` is what a brand-new repo is expected to satisfy.
  - `severity` is how bad it is when the facet is missing: `critical`, `high`, `medium`, `low`. The
    report sorts missing facets by severity.
    A single check can carry its own `level` to be stricter or looser than the facet.
- **A check must not claim a fact it did not verify.** A check that only reads files and text is
  correct; a check that samples (because of the scan cap) is honest and reports `info`. Never write a
  check whose pass would be a guess.
- **Prefer `manual-attest` over a fake check.** Some facts a machine cannot verify: "the coverage was
  reviewed", "the legal text was checked against the vendor's terms", "a human opened the live site".
  Do not invent a proxy keyword check that passes for the wrong reason. Use a `manual-attest` check
  with a `key`, and let the project record the fact once:

  ```json
  "attestations": {
    "web.canonical-url.reviewed": { "by": "vladu", "at": "2026-11-29", "note": "checked on staging" }
  }
  ```

  The check's default key is `<facetId>.<checkId>`, so you only need to set `key` when you want to
  read an attestation that predates the check id.

- **A truncated scan must report `INFO`.** This is enforced by the engine: when the file or byte caps
  in `text-match` are hit and the would-be result is a pass, the check returns `info` with
  "(inconclusive: scanned X of Y file(s); re-run with --deep)". Do not work around it.

## A complete example

This facet is valid against `catalog/schema/facet.schema.json`: it has the required `id`, `title`,
`summary`, `appliesTo` and `checks`, and only properties the schema allows.

```json
{
  "$schema": "https://standard.codwen.com/schema/facet.json",
  "id": "web.canonical-url",
  "title": "Canonical URLs",
  "version": "1.0.0",
  "summary": "Every rendered page declares exactly one canonical URL, so the same content is not indexed under several addresses.",
  "why": "Duplicate URLs split ranking signals and make one page appear twice in results; a canonical tag is the cheapest fix.",
  "severity": "medium",
  "level": "recommended",
  "appliesTo": {
    "kinds": ["site", "product", "app"],
    "surfaces": ["web"]
  },
  "paths": ["**/*.tsx", "**/*.html"],
  "docs": [
    {
      "title": "Canonical URLs",
      "url": "https://standard.codwen.com/facets/web.canonical-url"
    }
  ],
  "agent": {
    "instruction": "Set the canonical URL once, in the route that owns the content - never point two pages at each other.",
    "recipe": "Next.js: export metadata.alternates.canonical from the route. Plain HTML: a rel=canonical link in head."
  },
  "checks": [
    {
      "id": "canonical-tag",
      "type": "text-match",
      "globs": ["**/*.tsx", "**/*.html", "**/app/**/*.ts"],
      "pattern": "rel=[\"']canonical[\"']|alternates\\s*:\\s*\\{",
      "mode": "any",
      "message": "no canonical URL is declared for the rendered pages",
      "fix": "emit a rel=canonical link (or metadata.alternates.canonical) from the route that owns the content",
      "level": "core"
    },
    {
      "id": "canonical-reviewed",
      "type": "manual-attest",
      "key": "web.canonical-url.reviewed",
      "message": "no evidence that the canonical URLs were checked against the live site",
      "fix": "open two addresses for the same content, confirm both name one canonical URL, then attest it here",
      "level": "advanced"
    }
  ]
}
```

## The properties, in one place

### `text-match`: `file`, `globs` and `flags`

- `file` names ONE path (`"file": "CHANGELOG.md"`), `globs` names a set (`"globs": ["**/*.ts"]`). Both
  are honoured; with neither, the check scans the whole tree.
- `flags` is an optional JavaScript flag string (`"flags": "m"`). **Prefer `flags` over an inline-flag
  group**: `(?m)^…` is PCRE/Python syntax and JavaScript throws `Invalid group` on it, so the check would
  never compile and would simply FAIL forever. `codwen validate` refuses a pattern that does not compile.
- `^` anchors to the start of the FILE unless you ask for `"flags": "m"`. A `.gitignore` rule written as
  `"^\\.env"` without `m` only ever looks at the first line, which is why both shipped `.env` checks were
  silently blind and had to be fixed on 2026-11-29.

- `id`, `title`, `summary`, `appliesTo`, `checks` are required.
- `why` is the cost of not having it; `version` is the facet's own version string.
- `severity` is one of `critical` / `high` / `medium` / `low`; `level` is `core` / `recommended` /
  `advanced` (default `recommended`).
- `appliesTo` has `kinds`, `surfaces` and `excludeKinds`. `["*"]` means every one. An unknown kind
  becomes `["*"]` at run time, so nothing is silently skipped.
- `paths` is optional and used by `--changed`: the facet only runs when a changed file matches one of
  these globs.
- `docs` is a list of `{ title, url?, path? }`.
- `agent` is `{ skill?, instruction?, recipe? }`: guidance an agent applies when fixing the facet.
- `checks` is a non-empty list; each check needs `id`, `type` and `message`, plus `fix` and an
  optional per-check `level`. The arguments a check reads depend on its type (see the registry in
  `architecture.md`).
- `scaffold` is optional and unused by the current commands; it names a `template` under `templates/`
  and a destination `to`, and its `id` must answer one of the facet's checks.

## After you write it

1. Add the facet id to the profiles that should report it, in `catalog/profiles/*.json`.
2. `node bin/codwen.mjs validate` - it tells you if the id, the checks or the profile references are
   wrong.
3. `node bin/codwen.mjs explain <your.id>` - read it the way a user would.
4. `node bin/codwen.mjs facets` - confirm it appears under the right category.
