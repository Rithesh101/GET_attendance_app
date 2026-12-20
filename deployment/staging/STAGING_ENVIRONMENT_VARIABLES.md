# Staging environment variable inventory

Names and classifications are derived from source/config references. No values are included. Use separate staging values everywhere. `SUPABASE_DB_URL` is a database URL secret and must never be printed.

| Variable | Classification | Used by / meaning |
|---|---|---|
| `VITE_SUPABASE_URL` | Build-time frontend configuration | Staging Supabase project URL embedded in Vite build |
| `VITE_SUPABASE_ANON_KEY` | Build-time frontend configuration (public/publishable key) | Staging Supabase browser client; public, RLS remains mandatory |
| `APP_ORIGIN` | Edge Function secret | Exact staging HTTPS origin; CORS, origin checks, email callback links in `employee-admin`, origin verification in `device-security` |
| `SUPABASE_URL` | Edge Function runtime configuration | Supabase runtime project URL; must identify staging project |
| `SUPABASE_ANON_KEY` | Edge Function runtime configuration | Supabase user client key supplied to function runtime |
| `SUPABASE_SERVICE_ROLE_KEY` | Edge Function secret/runtime | Required server-side by `employee-admin` for invitation/audit operations; never frontend/worker |
| `SUPABASE_DB_URL` | Edge Function secret / DB credential | Direct hosted PostgreSQL URL used by both functions; host must match staging `SUPABASE_URL`, port 5432, TLS verify-full |
| `EMPLOYEE_ADMIN_DB_USER` | Edge Function DB identity configuration | Must equal `employee_admin_executor` |
| `EMPLOYEE_ADMIN_DB_PASSWORD` | Edge Function DB credential | Unique staging password for that role |
| `ATTENDANCE_DB_USER` | Edge Function DB identity configuration | Must equal `attendance_executor` |
| `ATTENDANCE_DB_PASSWORD` | Edge Function DB credential | Unique staging password for that role |
| `WEBAUTHN_RP_ID` | Edge Function security configuration | Staging hostname only; device-security relying-party ID |
| `ATTENDANCE_SMTP_HOST` | Edge Function SMTP configuration | Optional employee-admin notification SMTP host |
| `ATTENDANCE_SMTP_PORT` | Edge Function SMTP configuration | Optional; default 587 STARTTLS, 465 implicit TLS |
| `ATTENDANCE_SMTP_USER` | Edge Function SMTP credential/configuration | Optional notification mailbox user |
| `ATTENDANCE_SMTP_PASSWORD` | Edge Function SMTP secret | Optional notification mailbox credential |
| `ATTENDANCE_SMTP_FROM` | Edge Function SMTP configuration | Optional verified sender |
| `REPORT_DATABASE_URL` | Reporting-worker secret / DB credential | PostgreSQL URL, username must be `report_worker`; staging host/database only |
| `REPORT_DATABASE_URL_FILE` | Reporting-worker runtime credential path | Alternative systemd credential file; do not set with `REPORT_DATABASE_URL` |
| `REPORT_EXPECTED_PROJECT_REF` | Reporting-worker target isolation | Required target is fixed to the staging project; service unit also pins it |
| `REPORT_DATABASE_SSLMODE` | Reporting-worker infrastructure/security config | Set `verify-full` for hosted staging |
| `REPORT_DATABASE_SSLROOTCERT` | Reporting-worker infrastructure config | Optional approved CA path if system trust store lacks required CA |
| `REPORT_SMTP_HOST` | Reporting-worker config | Worker enforces `smtp.gmail.com` |
| `REPORT_SMTP_PORT` | Reporting-worker config | Worker enforces 587 / STARTTLS |
| `REPORT_SMTP_USERNAME` | Reporting-worker mailbox identity | Staging-only Workspace mailbox |
| `REPORT_SMTP_PASSWORD` | Reporting-worker secret | Password/app password; only for approved staging mailbox |
| `REPORT_SMTP_PASSWORD_FILE` | Reporting-worker runtime credential path | Alternative systemd credential file; do not set with `REPORT_SMTP_PASSWORD` |
| `REPORT_SMTP_FROM` | Reporting-worker mailbox identity | Must match authenticated staging mailbox |
| `REPORT_SMTP_TIMEOUT` | Reporting-worker config | SMTP timeout seconds |
| `REPORT_DELIVERY_LEASE_SECONDS` | Reporting-worker config | Claim lease, accepted 60–1800; greater than max runtime |
| `REPORT_MAX_RUNTIME_SECONDS` | Reporting-worker config | Worker run limit 60–7200 and less than lease |
| `REPORT_LOG_LEVEL` | Reporting-worker config | Logging level; keep logs metadata-only |
| `REPORT_LOCK_FILE` | Reporting-worker infrastructure config | Optional lock path; systemd runtime directory recommended |
| `REPORT_JOB_NAME` | Reporting-worker runtime config | Non-secret operational label |

`REPORT_DATABASE_SSLMODE` defaults to `verify-full` for non-loopback hosts; set explicitly for clarity. `REPORT_LOCK_FILE` is read by the worker and should point into its staging systemd runtime directory.

Local-only integration-test variables (not deployed): `LOCAL_SUPABASE_URL`, `LOCAL_SUPABASE_ANON_KEY`, `LOCAL_SUPABASE_SERVICE_ROLE_KEY`, `LOCAL_SUPABASE_DB_CONTAINER`, `PHASE4K_RUN_TAG`. Keep them out of hosted staging config.

Additional names referenced only by optional/sample local `supabase/config.jsonc` features: `OPENAI_API_KEY` (local Studio AI), `SENDGRID_API_KEY` (commented Auth SMTP example), `SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN` (optional SMS), `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET` (optional Apple OAuth), `S3_HOST`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` (optional experimental S3), and `SECRET_VALUE` (commented Vault/Edge secret placeholders). They are not needed by the current application and should remain unset unless a feature is separately selected. Hosted Auth SMTP is configured in the project's Auth settings; local Mailpit-compatible SMTP is in local config.

### Supabase platform configuration (not application env variables)

Set staging Auth Site URL, allowed redirect URLs, email signup/confirmation/password settings, templates, rate limits and Auth SMTP in that project's Auth settings. Set/verify database password, PostGIS extension, Edge Function secrets, and function deployments in the staging project. Never copy production values. Repository `supabase/config.jsonc` also contains local settings including disabled signup, password requirements and local SMTP examples; it is not the hosted project source of truth. There is no `supabase/config.toml` currently.

### Names reviewed and verification limits

Vite reads only the two `VITE_*` names in `src/supabase.js`; it contains no frontend runtime config endpoint. Function names above were checked in `supabase/functions/*/index.ts`. Worker names were checked in `reporting-worker/app/config.py`, systemd units and examples. Supabase runtime provides its own `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; these are not values to add to frontend. SMTP notification variables are optional and absence causes notification unavailable; keep them unset until a controlled staging recipient exists. Deployment host-specific variable names remain UNKNOWN until host design is selected.
