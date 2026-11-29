# The platform document (`codwen.platform.json`)

The Codwen Standard has two per-project documents:

- `codwen.project.json` - the **runtime** contract: which components to probe, on which environment,
  and where an alert goes. It predates the standard and is owned by the projects-health registry.
- `codwen.platform.json` - the **product** contract: the shape of the thing, as data.

This page is about the second one. It exists because six facets ask questions that a prose document
answers differently every time:

| facet                 | what it reads      | the question it answers                                          |
| --------------------- | ------------------ | ---------------------------------------------------------------- |
| `product.model`       | the whole document | does the product shape exist as facts at all                     |
| `product.visibility`  | `surface`          | what is public, private, per-user, shared; which data classes    |
| `identity.auth`       | `identity`         | which sign-in methods, providers, MFA, session strategy          |
| `authz.roles`         | `roles`            | which roles exist, what each may do, which screens each reaches  |
| `tenancy.model`       | `tenancy`          | single or multi tenant, the isolation key, how it is enforced    |
| `domains.registry`    | `domains`          | each host and its purpose, the canonical one, the redirects      |
| `distribution.stores` | `stores`           | which store each app ships to, its listing and privacy manifest  |
| `app.routes`          | `routes`           | the route convention, which routes are protected, the deep links |

## Shape

The schema is `catalog/schema/platform.schema.json`. A ready-to-edit skeleton is
`templates/codwen.platform.json`; write it with:

```
codwen apply --facet product.model --write
```

Every section is optional. A project declares only what it has, and each facet reports the parts that
are absent; a facet that does not apply to a project is reported as not-applicable, not as missing.

## Why structured, not prose

- **It is diffable.** A new host or a new role shows up as a line in review.
- **It is checkable.** `codwen check` reads a JSON pointer, so "no role lists its screens" is a
  finding, not an opinion.
- **It is one source.** The prose documents (a data map, a platform matrix, a workflows file) link
  here instead of restating what the code already knows.

## Keeping it true

The document is only worth having while it matches the running product. Two habits keep it honest:

1. A change that adds a host, a role, a store or a route updates this file in the same change.
2. `product.model` carries a `manual-attest` check (`platform-reviewed`) recording the date and who
   verified the document against the product.
