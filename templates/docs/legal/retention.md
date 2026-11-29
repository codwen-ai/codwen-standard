# Retention schedule

How long each category of data is kept and what happens when the period expires.

| Data category      | Retention period  | Trigger          | Action at expiry    | Basis                         |
| ------------------ | ----------------- | ---------------- | ------------------- | ----------------------------- |
| Account            | account + 30 days | account deletion | hard delete         | contract                      |
| Session / logs     | 90 days           | rolling          | delete              | security                      |
| Billing / invoices | 10 years          | legal            | archive             | legal obligation (accounting) |
| Analytics events   | 14 months         | rolling          | delete or aggregate | legitimate interest           |
| Backups            | 35 days           | rolling          | overwrite           | operations                    |
| Support tickets    | 24 months         | last activity    | delete              | contract                      |

## Rules that matter

- Every period has a written justification, not a default.
- Backups age out on their own schedule - say which, so an erasure request can be answered honestly
  ("your data is removed from the live system now and from backups within N days").
- A period that exists only in code is not a schedule: keep it here and reference the code path.
