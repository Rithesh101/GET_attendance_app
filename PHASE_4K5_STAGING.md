# Phase 4K.5 Staging Configuration and Validation

This guide is for a separate Supabase staging project and stable HTTPS staging hostname. The repository change does not choose a hostname, configure DNS/TLS, create hosted secrets, or deploy anything. Keep production settings untouched until the staging checklist has been completed and reviewed.

## Origins and Auth

Choose a stable origin such as `https://attendance-staging.example.com` and its matching hostname. Do not use an ephemeral tunnel URL. Set the Supabase Auth Site URL to the staging origin and allow the exact callback URLs required by the app:

- `https://attendance-staging.example.com/welcome`
- `https://attendance-staging.example.com/reset-password`
- `https://attendance-staging.example.com/email-updated`

Use the exact chosen origin for the `APP_ORIGIN` Edge Function secret. It must contain only scheme and host, with no path or trailing slash. Keep `WEBAUTHN_RP_ID` equal to the hostname only, without scheme or port. The same origin and RP ID must be used by the `device-security` function. Do not enroll credentials until the stable host is ready.

## Database and Auth setup

1. Confirm the designated staging Supabase project and verify that its project reference is not production.
2. Review migrations `20261209010000_self_service_profile_fields.sql` through `20261209060000_employee_admin_scoped_profile_api.sql`, plus the earlier Phase 4K migrations in order. The 090500 and 090600 migrations are part of the employee-admin security path.
3. Back up staging, then apply migrations through the approved staging process. Do not use `db reset` on a shared project.
4. Keep public Auth signup disabled. Provision the first active admin through the controlled Supabase dashboard flow; use the portal for employee invitations after that.
5. Configure Auth SMTP in Supabase Auth settings. Invitation and verification messages use Auth's configured mail service. Configure its rate limits and custom mail templates for the company domain.
6. Do not add a production redirect URL or production secret to staging.

## Edge Function secrets

Set secrets only in the staging Supabase project / Edge Function environment (or the local ignored function env file for localhost development). Never put these in `VITE_*` variables, source files, screenshots, logs, or this guide.

Required by `employee-admin`:

- `APP_ORIGIN` — exact HTTPS staging origin.
- Supabase's runtime-provided `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`.
- `SUPABASE_DB_URL`, `EMPLOYEE_ADMIN_DB_USER` (`employee_admin_executor`), and `EMPLOYEE_ADMIN_DB_PASSWORD`. The migration creates a dedicated login with no direct table grants and an explicit grant on the scoped profile API. The full effective function privilege set, including any `PUBLIC` grants, must be checked with `supabase/snippets/phase_4k8_executor_privilege_audit.sql`. Provision its password out of band; the service-role key is not used for profile-table operations.

`employee-admin` uses a direct PostgreSQL connection, not the Supabase REST client, for the scoped profile API. Its URL must be the direct project database endpoint `db.<project-ref>.supabase.co` on hosted environments; the Edge Function verifies the host against `SUPABASE_URL` and requires TLS with full certificate/hostname verification. Local development supports the local database hosts `db`, `localhost`, and loopback only. Put the three database variables in the ignored local Edge Function env file or Edge Function secrets. Do not put them in `VITE_*`, committed files, or logs.

The migration intentionally creates `employee_admin_executor` without a password. After applying it, set a unique generated password while connected as a database administrator using `psql`'s interactive `\password employee_admin_executor` command; do not put a password literal in a SQL script or shell command. Then set the matching `EMPLOYEE_ADMIN_DB_PASSWORD` in `supabase/functions/.env` for local `supabase functions serve --env-file supabase/functions/.env`, or in hosted Edge Function Secrets. Rotate by generating a replacement, changing the database role password and Edge secret in a coordinated maintenance window, then restart/recycle function isolates and verify new connections. Existing PostgreSQL sessions survive password changes; fresh connections need the matching value. Zero-downtime rotation needs a separately reviewed second executor identity and temporary dual-identity function check.

The `@db/postgres` pool is lazy and holds at most three connections per running function isolate. At scale, the possible connection count is up to three times the number of active isolates; include that upper bound in the database connection budget. The driver has no client-side connect cancellation or query timeout option. The function bounds its queue and acquisition response, while PostgreSQL startup options bound statements to 8 seconds and lock waits to 3 seconds. A timed-out in-progress driver connection is returned to the pool if/when it eventually completes.

Required by `device-security`:

- `APP_ORIGIN` — same exact staging origin.
- `WEBAUTHN_RP_ID` — staging hostname only.
- Supabase runtime credentials listed above.
- `SUPABASE_DB_URL`, `SUPABASE_URL`, `ATTENDANCE_DB_USER` (`attendance_executor` exactly), and `ATTENDANCE_DB_PASSWORD`. Provision the restricted login password out of band; it is attendance-commit authority. The function rejects a missing/different username, malformed endpoint, non-5432 hosted DB port, and a DB host other than `db.<project-ref>.supabase.co` matching the HTTPS `SUPABASE_URL` project. It forces `sslmode=verify-full` for hosted connections and rejects an explicitly weaker TLS mode. The PostgreSQL session must report `session_user = attendance_executor` before any allowlisted attendance RPC runs.

For local development only, plaintext is limited to loopback PostgreSQL endpoints (`localhost`, `127.0.0.1`, or `::1`) on port 5432 or the mapped Supabase DB port 54322, paired with a local Supabase URL on loopback or the local Kong alias (`kong` / `supabase_kong_<project>`). The database endpoint itself must be loopback; the Docker database alias `db`, public hosts, and non-local API URLs are rejected. The function sets local `sslmode=disable` only for this case. If the Edge runtime cannot reach a loopback-mapped database, the local Edge route remains unavailable until a secure runtime route is configured; do not substitute the Docker `db` alias, a broader database identity, or an insecure override.

The connection URL receives PostgreSQL `statement_timeout=8000` and `lock_timeout=3000`; connection acquisition is bounded to four seconds. A connection is released after the identity check and RPC, including errors. If a timed-out connection completes later, it is released without being used. Never put any executor password, service-role key, or full credential URL in `VITE_*`, source files, logs, or documentation.

The forward profile-write migration revokes direct `INSERT` or `DELETE` on `public.profiles` from browser roles and PUBLIC; apply it and verify the effective grants before staging. The profile RLS policies remain in place. Employee creation/activation must go through the verified invitation acceptance API, role and activation changes through their audited RPCs, and self-service remains limited to the granted name/department columns. Profile deletion is unsupported because attendance, invitation, device and audit history reference profiles; deactivate accounts through the audited activation API.

Optional for action email notifications from `employee-admin`:

- `ATTENDANCE_SMTP_HOST`
- `ATTENDANCE_SMTP_PORT` — default 587 with STARTTLS; port 465 uses implicit TLS.
- `ATTENDANCE_SMTP_USER`
- `ATTENDANCE_SMTP_PASSWORD`
- `ATTENDANCE_SMTP_FROM` — verified sender address accepted by the SMTP service.

If optional SMTP values are absent or delivery fails, notifications are marked unavailable in the admin audit log; the underlying invite, role, device, or activation action remains recorded. Auth invitation and email verification delivery use Supabase Auth SMTP and are configured separately. Avoid sending location, attendance times, or credentials in notifications.

## Staging acceptance checklist

Record build and migration versions, staging host, browser/device versions, outcomes, and sanitized errors. Never include passwords, tokens, WebAuthn challenges, service keys, or coordinates.

- [ ] Confirm public sign-up is disabled and the first admin is active.
- [ ] Invite a new employee; confirm the pending invitation and profile remain inactive before acceptance.
- [ ] Follow the invitation email, set a password, confirm the email, accept the invite, and confirm the profile becomes active once.
- [ ] Verify expired, duplicate, resent, and already accepted invitation behavior.
- [ ] Change profile email and verify the new address; confirm the profile/report recipient synchronize only after confirmation.
- [ ] Update employee name/department; check role and active-state changes require a reason and produce immutable audit entries.
- [ ] Confirm self-demotion/self-deactivation and removal of the final active admin are denied; verify designated-admin replacement behavior.
- [ ] Deactivate an employee; confirm sign-in/attendance authorization is blocked, active device credentials are revoked, and history remains readable to admins.
- [ ] Exercise day, week-to-date, month, and custom dashboard ranges across Asia/Kolkata midnight/month boundaries. Verify employee and department filters, pagination, chart totals, and CSV rows match.
- [ ] Verify an employee sees only their own attendance and cannot invoke admin directory or role RPC actions.
- [ ] Test invitations and verification email through Auth SMTP; if optional SMTP is configured, verify admin/employee action notification delivery and failure handling.
- [ ] Complete the separate Android/iOS browser and installed-PWA matrix in `PHASE_4K4_MOBILE_TEST_MATRIX.md`, including device registration, approval, replacement, revocation, replay and geofence failure.
- [ ] Review RLS, function grants, audit retention, backup/restore, privacy notice, attendance correction policy, and operations ownership.

After staging evidence has been reviewed, request explicit production release approval and prepare a separate production migration/secret/deployment plan. This guide does not authorize production changes.
