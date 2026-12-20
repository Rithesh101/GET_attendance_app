# Phase 4K.11 — Pre-Staging Readiness Audit

Audit date: 2026-12-09 (Asia/Kolkata). Scope: read-only repository and local validation. No production or staging system was accessed; no deployment or database mutation was performed.

## Executive decision

**NO-GO for a controlled staging release from this checkout until the P1 items below are addressed and verified.** The strongest code checks pass, and the user reports 207/207 isolated pgTAP assertions passing. However, current source still grants authenticated admins direct profile INSERT/DELETE through the broad initial policy, bypassing the invitation and audited admin APIs. The device-security Edge Function also accepts an arbitrary configured DB username and does not enforce remote TLS in code. These are security-boundary defects/misconfiguration hazards, not documentation-only gaps.

No P0 finding was established. The P1 findings are source-confirmed. Database catalog/role checks, Edge Function checks, and live/physical flows were not available in this environment and are not represented as passed.

## Architecture inventory

- **Frontend:** React 18 + Vite PWA. `src/main.jsx` manages authentication, profile gating, attendance and role-specific reporting; supporting modules handle date-bounded reports, CSV, geolocation, demo analytics, password policy, and WebAuthn ceremonies.
- **Supabase database:** 31 SQL files are present under `supabase/migrations`: 28 timestamp-formatted CLI migration files plus three legacy `001_`, `002_`, and `003_` SQL files. The new timestamped file is `20261209110000_profile_write_privilege_hardening.sql`. The source includes profiles, geofences, attendance sessions, device-private challenge/audit tables, employee invitation/audit tables, leave overrides, and reporting-private approval/delivery ledger structures.
- **Edge Functions:** `employee-admin` and `device-security`, both configured with `verify_jwt: true`. Employee profile reads/writes use a dedicated database identity and scoped SQL API; device attendance uses a separate direct-Postgres executor and allowlisted parameterized RPC calls.
- **Reporting worker:** Python one-shot worker with an allowlisted restricted DB interface, report builders, SMTP client, systemd service and timers, deployment runbook, and mocked unit tests.
- **Configuration/docs:** `.env.example` contains only Vite Supabase URL/public anon key placeholders. `PHASE_4K5_STAGING.md` documents Edge secrets, executor roles, auth SMTP, and staging acceptance. Local auth config disables public signup and email confirmation, enables double-confirmed email changes, and sets an 8-character password minimum; hosted staging must explicitly use production-appropriate auth values.

## Security findings register

| ID / priority | Finding and evidence | Impact | Required remediation |
|---|---|---|---|
| S1 — **P1, before staging** | `001_initial.sql` grants `SELECT, INSERT, UPDATE, DELETE` on `public.profiles` to `authenticated` and creates an `admin manages profiles` `FOR ALL` policy. `20261209010000_self_service_profile_fields.sql` revokes direct role/active UPDATE only; `20261209060000_employee_admin_scoped_profile_api.sql` revokes direct profile rights from `service_role`, not `authenticated`. The employee-admin suite asserts that browser callers cannot update `role`/`is_active`, but does not assert no authenticated INSERT/DELETE. | An authenticated admin can directly insert a profile for an existing Auth identity, including `role='admin'` and active status, without the invitation acceptance checks, role RPC, designated-admin reconciliation, or employee-admin audit. Direct DELETE can bypass the deactivation/audit workflow where foreign keys permit. | Add a forward migration revoking `INSERT` and `DELETE` on `public.profiles` from `authenticated` (and ensure no PUBLIC grant); keep required read and column-scoped self-service update rights. Route profile creation/deletion through audited, server-checked APIs. Add pgTAP assertions for table INSERT/DELETE denial and regression cases for invite/admin invariants. Preserve RLS and RPC checks. |
| S2 — **P1, before staging** | `device-security/index.ts` reads `ATTENDANCE_DB_USER`, puts any configured value into `SUPABASE_DB_URL`, and opens a pool when URL/user/password are nonempty. Unlike `employee-admin`, it does not require the exact `attendance_executor` name, constrain remote host/port, or set a verified TLS mode in the URL. | A deployment misconfiguration can run the attendance RPC allowlist under a broader identity (including a database administrator) and can use an unverified/non-TLS remote connection. This weakens the executor boundary and risks credential interception. | Fail closed unless the configured role is exactly `attendance_executor`; validate hosted DB hostname against `SUPABASE_URL`, require `sslmode=verify-full` (local loopback only may disable TLS), set statement/lock/connect limits, and verify `session_user` on the database side. Add startup/config regression tests and live TLS/identity checks. |
| S3 — **P1, release evidence gate** | This audit could not query the current database or run the privilege audit. The request states 29 migrations applied and 207/207 SQL assertions passed, but this shell could not independently re-read the isolated migration history or catalog. The checkout now contains 31 SQL files (28 timestamped CLI migrations plus three legacy names), so the stated migration count needs reconciliation with CLI history and baseline treatment before a release. | A file/history mismatch can cause schema drift or an incomplete staging apply. Role grants may also differ from source. | In the isolated/staging clone, record `supabase migration list`, compare all 28 timestamped migration IDs against repository files, explicitly document whether/how the three legacy scripts were baselined, and run the read-only executor privilege audit after migrations. Do not edit history to force a match. |
| S4 — **P2, before production** | Attendance geofence checks validate the supplied coordinates, accuracy and capture time against the polygon; the WebAuthn ceremony binds the approved device, not the GPS receiver. | A rooted device, browser instrumentation, or location-mocking tool can submit an in-fence location. Geofence math is not proof of physical presence. | Treat GPS as a risk signal, document the accepted threat model, and consider device attestation or independent presence checks if payroll/legal policy requires stronger location assurance. Test mock-location behavior on the supported Android/iOS matrix. |
| S5 — **P2, before production** | Local Supabase config has `enable_confirmations: false` while `double_confirm_changes` is true. This is suitable for local tests but does not prove hosted Auth confirmation, SMTP, redirect allowlists, or recovery templates are correctly set. | Staging could activate accounts or email changes under weaker Auth settings than the SQL and UI workflows assume. | Configure staging with public signup disabled, required email confirmation, verified Auth SMTP, exact HTTPS Site URL/redirect allowlist, and double-confirm email changes; verify invite, recovery, and email-change flows end to end. |
| S6 — **P2, before production** | No Android/iOS physical-device, installed-PWA, assistive-technology, poor-network, or GPS-mock test was run in this audit. Existing browser tests are unit-level. | Browser/platform authenticator behavior, permission recovery, screen-reader use, and offline error states remain unknown. | Complete the device matrix in `PHASE_4K4_MOBILE_TEST_MATRIX.md` against staging, recording OS/browser/device versions and sanitized results. |
| S7 — **P2, before production** | The worker README explicitly says its local `report_worker` credential is not provisioned; unit tests use mocked database and SMTP. No actual report-worker DB session or SMTP send was tested. | Connection ACLs, report recipient authorization, scheduling, SMTP policy, and delivery behavior remain operationally unproven. | Provision a unique secret-manager credential only after catalog verification; run read-only worker preview and controlled single-recipient staging delivery, then verify ledger/retry/recovery behavior. |
| S8 — **P2, before production** | Backup archives were created and catalog-inspected in Phase 4K.10, but no restore drill is recorded. | A dump can exist yet still fail operational recovery due to missing roles/extensions or incomplete restore steps. | Restore the backup into a disposable isolated project and validate schema, roles, row counts/checksums, and application startup. Keep the original local DB untouched. |

### Security controls that source review supports

- Employee session reads are scoped by RLS to own profile/attendance; admin reads use the application role helper. Attendance has a unique partial index allowing only one open session per employee.
- Direct browser updates to `profiles.role` and `profiles.is_active` are revoked. Role/activation RPCs check an active admin, reject self-target operations, lock shared administrator state, protect the last admin/designated recipient, and write audit events.
- Invitation acceptance binds the pending invite to the authenticated Auth user, confirmed email and invitation metadata, then creates/reactivates only an employee profile. This control is weakened by S1's direct profile INSERT path.
- `employee-admin` pins its configured role to `employee_admin_executor`, validates local/hosted endpoint shape, enforces full TLS verification for hosted DB connections, bounds queue/pool use, and uses an SQL API guarded by `session_user`.
- WebAuthn registration and assertion verification pass expected challenge, origin and RP ID and require user verification. Registration rejects multi-device/backup-eligible credentials. Challenge rows are short-lived; SQL row locks and atomic consumption/counter checks prevent reuse. Device status is rechecked during commit.
- The database geofence rejects invalid coordinates, stale readings, low accuracy and points whose reported accuracy radius reaches the boundary. These checks do not prevent OS/browser GPS spoofing (S4).
- The attendance executor test suite asserts no direct profile/session/geofence/device/reporting table access and a narrow function allowlist. The reporting worker source restricts DB identity to `report_worker`, requires `verify-full` for remote connections, parameterizes calls, and sends one authorized recipient per message. Current catalog state was not queried here.
- Reporting email synchronization trusts only confirmed Supabase Auth email, serializes on the recipient lock, revokes inactive-email approvals, suppresses pending/retryable deliveries to the old address, and writes an audit row. Admin-selected inactive email approvals are exact-address and revokeable.
- Employee admin audit uses an append-only trigger. Device challenges/security audit are cleaned by bounded retention; challenge retention is 30 days and security audit retention 400 days.

## Functional coverage matrix

| Journey or feature | Evidence available | Status |
|---|---|---|
| Admin invitation, invite restrictions, employee profile acceptance | SQL suites and Edge source; no real Auth mail/acceptance run | Partially covered; live flow required |
| Password set/sign-in/recovery | Frontend auth/profile tests and password policy tests; no Auth SMTP E2E | Partially covered |
| Employee/admin profile access and role changes | RLS/RPC source and SQL tests; direct INSERT/DELETE gap S1 | Blocked by S1 |
| Device enrollment/approval/replacement/revocation | WebAuthn client unit tests and SQL tests; no live Edge/browser ceremony | Not end-to-end verified |
| Punch-in/out, replay, duplicate prevention, counter | SQL + unit coverage; no local Edge commit test in this audit | Not end-to-end verified |
| Geofence and location accuracy | SQL/source checks; no physical/mock-location device run | GPS spoofing limitation remains |
| Personal/team reports, filters, pagination, CSV | JS report tests, worker unit tests, reporting SQL tests | Automated coverage present; live isolation/worker connection unverified |
| Leave approval/revocation and exception status | Leave SQL suite and source review | SQL coverage reported; no admin UI or live workflow verification |
| Email change and report suppression | Verified Auth sync implementation and reporting workflow test in reported SQL run | SQL workflow reported passing; real Auth confirmation/Edge redirect not tested |
| Schedules, retry/recovery, mail | Worker mocks and systemd/runbook review | Live DB/SMTP/scheduler behavior unverified |
| Android/iOS PWA/accessibility/session expiry | Responsive styles and manifest/service-worker source only | Physical/manual validation required |

## Validation performed for this audit

- `npm test`: **34 passed, 0 failed**.
- `npm run build`: **passed**.
- `python -m unittest discover -s tests -v` in `reporting-worker`: **38 passed, 0 failed** (mocked/unit tests, not live DB or SMTP integration).
- `git diff --check`: **passed**; only existing LF-to-CRLF warnings were emitted.
- Isolated SQL: **not executed in this audit**. The user reports the prior isolated run passed 11 files and **207/207 assertions**; this report treats that as supplied evidence, not independently revalidated output.
- Edge type/syntax checks: **not executed**; Deno is not installed in this shell.
- Migration history/privilege catalog: **not executed**; local Supabase CLI is blocked by a permission error writing `C:\Users\rithi\.supabase\telemetry.json`, and Docker access is denied by the workspace sandbox. No DB reset, database query, or stack operation was attempted.
- Backup metadata: the Phase 4K.10 directory currently contains the recorded non-empty dumps, globals and privilege audit. A restore drill was not run.
- No staging, production, SMTP, or physical device access was used.

## Operational readiness checklist

- [ ] Resolve S1 direct profile INSERT/DELETE grants and add tests.
- [ ] Resolve S2 attendance executor identity and remote TLS enforcement.
- [ ] Reconcile 30 migration files with the isolated database history and baseline legacy scripts.
- [ ] Re-run the 28 timestamped migrations in a disposable staging clone; record exact history and privilege audit.
- [ ] Provision Edge secrets out of band: exact `APP_ORIGIN`, `WEBAUTHN_RP_ID`, runtime Supabase keys, `SUPABASE_DB_URL`, `ATTENDANCE_DB_USER/PASSWORD`, and `EMPLOYEE_ADMIN_DB_USER/PASSWORD`. Never put private values in `VITE_*` or logs.
- [ ] Verify the worker `report_worker` credential, TLS, connection cap, pool/timeouts and SMTP sender configuration.
- [ ] Configure staging Auth Site URL/redirect URLs, email confirmation, double-confirm email changes, Auth SMTP, and invite/recovery templates.
- [ ] Confirm backup restore and rollback/forward-fix procedure.
- [ ] Run employee onboarding, verified email sync, WebAuthn attendance, reporting, deactivation, and leave workflows against staging.
- [ ] Complete Android/iOS and accessibility matrix; document GPS spoofing acceptance.

## Next controlled staging validation commands

Run only from the dedicated staging checkout/project after S1/S2 fixes and with secrets in the approved secret store. The following are validation commands, not authorization to deploy:

```powershell
npm ci
npm test
npm run build
python -m unittest discover -s tests -v  # from reporting-worker
supabase --workdir "$STAGING_ROOT" migration list
supabase --workdir "$STAGING_ROOT" db push --dry-run
supabase --workdir "$TEST_ROOT" test db
deno check supabase/functions/employee-admin/index.ts
deno check supabase/functions/device-security/index.ts
# Run the SELECT-only executor privilege audit against the staging clone.
# Then run the Edge Function/browser smoke matrix against isolated staging.
```

Do not use `db reset` on any existing project. Capture migration IDs, sanitized logs, privilege-audit results, browser/device versions, and before/after synthetic-fixture counts. Keep all passwords, JWTs, WebAuthn challenges, and DB URLs out of the audit evidence.

## Decision

**No-go for staging release from this checkout until S1 and S2 are fixed and migration/privilege state is reconciled.** The frontend and worker unit/build checks pass; the supplied SQL result is strong but does not close the source-level direct profile-write gap or prove the current deployed catalog and Edge credentials. After those P1 items are fixed and the controlled checks above pass, staging can proceed for the physical-device and live integration validation that staging is intended to provide.

## Phase 4K.12 implementation addendum

Forward migration `20261209110000_profile_write_privilege_hardening.sql` now revokes profile INSERT/DELETE from PUBLIC, anon, and authenticated while leaving SELECT and column-scoped UPDATE grants unchanged. `employee_administration.test.sql` now checks the effective ACLs, denied employee insert, and successful invitation acceptance through `employee_admin_executor`, including employee role, activation, invitation status, and audit assertions.

`device-security/dbSecurity.js` now validates the exact `attendance_executor` role, the project-matched hosted endpoint and port, enforced `verify-full`, or a loopback-only DB development exception. It adds server statement/lock timeouts, a four-second bounded connection acquisition with late-release handling, and a `session_user` check before each RPC. Node tests exercise accepted/rejected config, identity mismatch, timeout and release behavior. The employee-administration SQL plan increased by 11 assertions (15 to 26), and the self-service SQL plan increased by three (5 to 8); the previously reported 207-assertion suite would now plan 221 assertions if all other plans are unchanged. That projected suite was not run. These are implementation and unit-test changes; they do not substitute for applying the migration to the isolated project, running the SQL suite, Deno checking, or querying actual PostgreSQL session identity. S1/S2 should not be marked resolved until those regression suites pass and the read-only privilege audit succeeds.
