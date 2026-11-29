# External integrations

Every third-party service the product depends on, in one place.

| Service     | Purpose             | Criticality | Credential (name)   | Where the value lives | Docs                    |
| ----------- | ------------------- | ----------- | ------------------- | --------------------- | ----------------------- |
| e.g. Stripe | payments            | high        | `STRIPE_SECRET_KEY` | Secret Manager        | https://docs.stripe.com |
| e.g. Sentry | error tracking      | medium      | `SENTRY_DSN`        | env/secret            | https://docs.sentry.io  |
| e.g. Brivio | transactional email | high        | `BRIVIO_API_KEY`    | Secret Manager        | https://api.brivio.ro   |

## Rules

- Every outbound call has a timeout and a bounded retry with backoff and jitter.
- Every write to a vendor carries an idempotency key where the vendor supports one.
- A vendor failure degrades one feature and is mapped to a typed error - never propagated raw to the user.
- The credential is read from the secret store, never from the repo, and it is named in `.env.example`.

## Resilience per integration

| Service | Timeout | Retries | Circuit breaker / fallback | Webhook in | Webhook out (signed) |
| ------- | ------- | ------- | -------------------------- | ---------- | -------------------- |
|         |         |         |                            |            |                      |
