# Staging Edge Functions and WebAuthn

Deploy `employee-admin` and `device-security` only to the new staging Supabase project after its migrations and secrets are ready. Never deploy with production project ref, keys, DB URL, or `APP_ORIGIN`.

## Secrets/configuration matrix

| Function | Required staging config/secrets | Checks |
|---|---|---|
| `employee-admin` | `APP_ORIGIN`, runtime `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`, `EMPLOYEE_ADMIN_DB_USER=employee_admin_executor`, `EMPLOYEE_ADMIN_DB_PASSWORD` | Exact origin; direct staging project DB host matching runtime project; port 5432/TLS verify-full; least-privilege scoped profile API; service role only for separate required Auth invitation/audit operations |
| `device-security` | `APP_ORIGIN`, runtime `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `WEBAUTHN_RP_ID`, `SUPABASE_DB_URL`, `ATTENDANCE_DB_USER=attendance_executor`, `ATTENDANCE_DB_PASSWORD` | Exact origin and RP binding; staging project match; TLS verify-full; PostgreSQL `session_user` check and narrow RPC allowlist |
| `employee-admin` optional notices | `ATTENDANCE_SMTP_HOST`, `ATTENDANCE_SMTP_PORT`, `ATTENDANCE_SMTP_USER`, `ATTENDANCE_SMTP_PASSWORD`, `ATTENDANCE_SMTP_FROM` | Omit until approved; route only to controlled test inboxes. This sends admin/employee event notifications and has recipients derived from active staging admin plus action recipients. |

Supabase CLI's hosted runtime provides `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`; configure/verify through staging project secrets/deployment interface. User credentials above are separate from Auth SMTP settings. `SUPABASE_SERVICE_ROLE_KEY` must never be exposed to the browser or reporting worker.

## WebAuthn binding steps

1. Assign DNS and issue/verify certificate for final staging hostname before device enrollment.
2. Set `APP_ORIGIN=https://<staging-host>` with no trailing slash/path; set `WEBAUTHN_RP_ID=<staging-host>` with no scheme/port/path.
3. Set the same exact app origin for both Edge Functions. Confirm browser origin and function allow-origin match exactly. Set Supabase Auth Site URL to the origin; allow only exact invite/recovery callback paths.
4. Deploy functions to staging, inspect deployment result without printing secrets, then verify an authorized browser request succeeds and a mismatched Origin is rejected.
5. Enroll dedicated staging devices for staging test users only. If hostname/RP ID changes later, expect prior credentials to be unusable there; revoke/re-enroll staging devices. Do not weaken backup eligibility checks or challenge validation.

## Safe deployment shape

Use the commands in `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md`: the installed CLI is 3.5.0 and hosted commands support explicit `--remote=<staging-ref>` targeting. Verify the project list and each command's `Target:` line. The JSONC file describes local configuration and does not establish the hosted target. Never place secrets in CLI flags, history, source or output. Capture project ref, function names, version/commit, timestamp and health, redacting secret values.

After deployment verify:

- Function health/response contains no secret or connection detail.
- Correct authenticated staging user is accepted; missing/invalid JWT rejected.
- `employee-admin` derives actor permissions from the staging DB and invitations land in controlled inbox.
- `device-security` rejects bad Origin, RP ID mismatch, expired/replayed/invalid challenges, revoked devices, unregistered devices, and wrong DB session identity.
- CORS allows only the staging app origin.
- No staging function secret contains production host/ref or production credential.

On a fresh disposable local project, `device-security` passed 55 WebAuthn/database assertions and `employee-admin` returned its authenticated directory through the scoped profile API. A local-only validator fix permits the Supabase Docker `db` alias only alongside a local API origin; hosted endpoint and `verify-full` checks remain unchanged. This proves local executor identity behavior, not hosted TLS/network reachability. Direct staging connectivity remains **HOLD** until it is tested against the verified hosted project. Transaction-pooler format/protocol compatibility remains untested; see `STAGING_DATABASE_CONNECTIVITY.md`.
