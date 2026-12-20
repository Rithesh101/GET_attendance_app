# Manager phone demonstration — readiness and blockers

**Status: NOT DEPLOYED. No staging HTTPS URL exists yet.** No hosted Supabase project was accessed or modified. Deployment remains blocked until the staging target, hosting, and deployment authorization are provided and the hosted database acceptance checks pass.

## Definitive blockers, in priority order

| Priority | Blocker | Evidence / requirement to close |
|---|---|---|
| 1 | Hosted staging project identity and authorization are absent | Provide the existing staging project ref, project name/org, owner/operator, and explicit authorization for the named staging deployment. The repository CLI is 3.5.0; hosted commands require an explicit `--remote=<staging-ref>`. |
| 2 | Hosted Edge-to-Postgres route is unverified | Both functions pass local disposable DB tests with their distinct executor identities. Hosted IPv6/IPv4 routing, `sslmode=verify-full` certificate/hostname validation, actual `session_user`, network restrictions, and aggregate connections have not been tested. |
| 3 | Pooler alternative is unverified | Local Supavisor did not start. Current function URL guards reject shared pooler host/port/user syntax. Do not use it until a compatible driver configuration and real transaction/concurrency tests pass. |
| 4 | HTTPS host and hosting infrastructure are unknown | Provide the chosen host/location, DNS owner, hosting account, available CPU/RAM/disk, inbound 80/443 route, and public reachability. The runbook contains no discovered VM facts. DNS, Caddy, or VM changes have not been made. |
| 5 | Staging Auth and email setup are unknown | Provide the designated manager staging email, controlled employee/recovery test inbox, Auth SMTP choice, Site URL, exact callback allowlist, and confirmation/password policy. No real user or production data may be copied. |
| 6 | Executor secrets and worker SMTP are not provisioned | Set unique staging-only passwords for `employee_admin_executor`, `attendance_executor`, and `report_worker`; store them only in the approved secret store. Provide a controlled reporting mailbox if report email is to be tested. No SMTP send or recurring timer is authorized. |
| 7 | Physical phone acceptance is not run | Android/iPhone model, OS/browser, final HTTPS origin, office test location/geofence, and manager availability are needed for the device/WebAuthn/GPS tests. Desktop emulation is insufficient. |

## Verified local evidence

- Bootstrap guard tests passed on a new disposable local Supabase project: wrong email, non-owner executor, existing profile, existing audit entry, forced audit-insert rollback, successful Auth-linked active admin plus audit, and repeat failure without mutation. Restricted audit access and scoped executor grants remained unchanged.
- Current database SQL suite passed: 11 files, 217 assertions.
- `device-security` local Edge/WebAuthn integration passed 55 assertions after fixing the local-only Docker `db` hostname validation. This exercised real local Auth JWTs, database operations, device/challenge controls, geofence and concurrency. Local PostgreSQL SSL was disabled; hosted TLS remains unverified.
- `employee-admin` local Auth sign-in and directory request succeeded through `employee_admin_executor` and its scoped SQL API.
- Reporting worker unit suite passed 40 tests (the opt-in employee-admin login integration is skipped by default). Local `report_worker` identity verification and manual `--dry-run` passed. After the date-sensitive fixture fix, its fake-SMTP end-to-end test passed with 18 synthetic deliveries, recipient/inactive-employee checks, and report/CSV privacy assertions. The stub sent no email.
- Both disposable projects, their database volumes and temporary local credentials were removed. No result above proves hosted routing/TLS or a physical-phone feature.

## Staging architecture and deployment sequence

**Candidate architecture:** serve the existing Vite build from the selected HTTPS staging host; use the separate hosted Supabase project for Auth, Postgres, and the two Edge Functions; run the Python reporting worker as a separate manual/oneshot service using `report_worker`. The Edge Functions continue to authenticate the caller's Supabase JWT and connect to Postgres as their dedicated executor roles. The worker checks its PostgreSQL `session_user` as `report_worker` and has a five-second connection timeout. Keep all scheduled report timers absent or disabled.

This candidate uses the current application code and passes local integration checks. Enable it only if a hosted staging smoke test proves direct PostgreSQL reachability, full TLS hostname verification, exact executor `session_user`, and an acceptable connection budget. Supabase Edge Functions support Deno TCP, while current Supabase guidance recommends transaction pooling for Edge workloads; transaction mode does not support prepared statements and this driver path has not passed a real pooler test. If direct access fails or network restrictions are mandatory, stop for a reviewed pooler or separately secured HTTPS backend design that preserves executor identities and all SQL guards. Do not substitute `service_role` for a DB login.

Deployment gates and explicit staging CLI commands are in `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md`. Migration order and bootstrap prerequisites are in `STAGING_DATABASE_SETUP.md` and `STAGING_ADMIN_BOOTSTRAP.md`. Do not run hosted commands until the exact ref is verified and deployment is explicitly authorized. The required project URL, function secrets, frontend variables, Auth callbacks, WebAuthn origin, worker credentials, and SMTP names are inventoried in `STAGING_ENVIRONMENT_VARIABLES.md`.

## Required inputs

1. Existing staging Supabase project ref, project name, organization, project owner, and who will authorize the migration/deployment window.
2. Staging HTTPS hostname, DNS owner, hosting provider/account/location, and verified available host resources/network routes.
3. Designated manager's staging email and controlled synthetic employee/recovery inboxes.
4. Auth SMTP decision and controlled sender/mailbox details; optional employee-admin notification SMTP decision.
5. A controlled reporting mailbox and Workspace policy details only if a one-time staging send is later approved. Recurrence remains off.
6. Office test coordinates/geofence and the physical phone model, OS, and browser the manager will use.
7. Secure operator path for provisioning the three unique database executor passwords and corresponding staging-only secret storage.

Do not send passwords, tokens, database URLs, or production credentials in chat. Provide account/project/hostname identifiers and a secure provisioning route only.

## Initial administrator onboarding

After staging migrations and hosted connectivity are approved, create a confirmed Auth identity for the designated manager in the staging project. Verify the Auth UUID and confirmed email. As the verified staging database owner, run the guarded one-time SQL in `sql/bootstrap_first_admin.sql` after replacing its placeholders in a protected working copy. Confirm the Auth UUID/profile UUID match, `role='admin'`, active status, and the private audit entry. Never use the README's obsolete direct profile insert.

Send the manager the staging HTTPS URL only after function metadata and Auth redirects have been verified. The manager signs in using the invitation/password flow, invites a synthetic employee to the controlled test inbox, and has that employee accept the invite and sign in on the phone. Enroll the phone through the existing device approval flow, then run the punch/geofence and administrator review steps in `STAGING_VALIDATION_CHECKLIST.md`. Keep administrator and employee accounts distinct during these tests.

## Phone acceptance record

Use the detailed checklist in `STAGING_VALIDATION_CHECKLIST.md`; it contains a `PASS`, `FAIL`, or `NOT TESTED` status field for each scenario. At present, every staging and physical-phone scenario is **NOT TESTED**. Record the final HTTPS URL, app revision, project ref, phone model/OS/browser, pseudonymous user, timestamp, result, and redacted evidence. Do not record passwords, tokens, WebAuthn assertion bytes, or unnecessary location detail.

**Actual staging HTTPS URL:** unavailable until the hostname and hosting environment are supplied and deployment is authorized.
