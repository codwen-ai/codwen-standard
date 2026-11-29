# Data map (records of processing)

One row per category of personal data. Keep it true: this is the document you answer a
supervisory authority with.

| #   | Data category | Examples             | Purpose             | Lawful basis        | Where stored  | Processors       | Retention                 | Notes               |
| --- | ------------- | -------------------- | ------------------- | ------------------- | ------------- | ---------------- | ------------------------- | ------------------- |
| 1   | Account       | email, name, user id | sign-in, service    | contract            | primary DB    | hosting          | life of account + 30 days |                     |
| 2   | Usage         | pages viewed, events | product improvement | legitimate interest | analytics     | analytics vendor | 14 months                 | pseudonymised       |
| 3   | Billing       | plan, invoices       | billing             | legal obligation    | DB + payments | payments vendor  | 10 years (accounting)     | no card data stored |
| 4   | Support       | tickets, emails      | support             | contract            | helpdesk      | helpdesk vendor  | 24 months                 |                     |

## Special-category data

List anything in the GDPR art. 9 set (health, biometrics, ethnicity, ...) explicitly, or state that none
is processed.

## Data flows

A short Mermaid diagram of where personal data moves:

```mermaid
flowchart LR
  User -->|form| App
  App -->|store| DB[(Primary DB)]
  App -->|events| Analytics[(Analytics)]
  App -->|charge| Payments[(Payments)]
```

## Deletion

State what deletion means per row: hard delete, anonymise, or legal-hold, and which code path performs it.
