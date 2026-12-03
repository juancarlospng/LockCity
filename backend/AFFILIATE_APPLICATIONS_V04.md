# Lock City V04 applications and public Programs branding

V04 adds a public application intake to the existing Operator and V03 affiliate model. It does not create an affiliate when a public form is submitted.

## Architecture

1. The browser submits to the same-origin Next.js route `POST /programs/apply`.
2. The Next.js server validates origin and body size, hashes the client network identifier, and signs the exact body.
3. Operator verifies the time-bound signature, validates the complete schema, applies a database-backed rate limit, reserves an idempotent audit operation, and writes a `pending` application.
4. Authenticated Operator users can review the application at `/operator/applications`.
5. Approval creates the V03 affiliate and changes the application to `approved` in one database transaction. Failure leaves the application unapproved.

No Supabase, WooCommerce, session, password or Operator bearer credential is exposed to the public browser.

## Migration

Apply `migrations/008_affiliate_applications_v04.sql` only to the staging database after confirming its identity. The migration creates:

- `affiliate_applications`
- `affiliate_application_rate_limits`

Both tables force RLS, revoke `PUBLIC`, `anon` and `authenticated`, and grant only the server-side `service_role` the required access.

## Environment variable names

Operator Preview:

- `DATABASE_URL`
- `AFFILIATE_APPLICATION_PROXY_SECRET`
- `AFFILIATE_APPLICATION_SUBMIT_ENABLED`
- existing Operator authentication and WooCommerce variables

Frontend Preview:

- `OPERATOR_API_URL`
- `OPERATOR_PROTECTION_BYPASS_SECRET` when Preview protection requires it
- `AFFILIATE_APPLICATION_PROXY_SECRET`

Use the same new random proxy secret in the two Preview deployments. Keep `OPERATOR_AFFILIATE_WRITE_ENABLED=false` except during an explicitly authorized administrative approval test.

## Public contract and branding

- `GET /programs` — public **Lock City Programs** application experience
- `GET /affiliates` — permanent compatibility redirect to `/programs`
- `POST /programs/apply` — canonical same-origin browser proxy
- `POST /affiliates/apply` — compatibility alias for existing integrations
- `POST /api/operator/v1/affiliate-applications` — signed server-to-server intake
- `GET /api/operator/v1/affiliate-applications/public-status` — public boolean availability

The public label is **Lock City Programs** and the primary CTA is **Apply to Join**.
Internal models, Operator routes, environment variables and database tables retain
the technical `affiliate` terminology.

Duplicate normalized emails return `APPLICATION_ALREADY_EXISTS`. A fingerprint may attempt at most five submissions per UTC hour. Raw IP addresses are never stored.

## Administrative contract

- `GET /api/operator/v1/affiliate-applications`
- `GET /api/operator/v1/affiliate-applications/{id}`
- `GET /api/operator/v1/affiliate-applications/{id}/audit`
- `PATCH /api/operator/v1/affiliate-applications/{id}`
- `POST /api/operator/v1/affiliate-applications/{id}/approve`

All administrative reads require the existing Operator session or bearer authorization. Mutations additionally require CSRF/origin validation for browser sessions, idempotency and `OPERATOR_AFFILIATE_WRITE_ENABLED=true`.

## Rollback

- Disable new submissions with `AFFILIATE_APPLICATION_SUBMIT_ENABLED=false`.
- The public Programs UI reads the effective state from the public-status endpoint. Missing,
  malformed or unreachable status fails closed and disables submission without exposing secrets.
- Keep affiliate writes disabled.
- Roll back the Preview deployment if UI or API behavior regresses.
- Do not delete applications or affiliates. Reject an application or suspend a mistakenly created affiliate through audited administrative operations.
