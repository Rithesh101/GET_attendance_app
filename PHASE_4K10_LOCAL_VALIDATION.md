# Phase 4K.10 — local Supabase validation

Date: 2026-12-09 (Asia/Kolkata). Scope: local development stack only.

## Docker and Supabase state

The Codex command shell is PowerShell. Initial commands in the default sandbox could not open Docker Desktop's Linux named pipe. A read-only elevated inspection then succeeded; no Docker permissions or configuration were changed.

| Check | Result |
| --- | --- |
| `docker desktop status` | Running |
| `docker context show` | `desktop-linux` |
| `docker info` | Docker Desktop 28.4.0; 14 containers total, 10 running, 4 stopped |
| Supabase CLI | Repository-local CLI 3.5.0 |
| Local Supabase target | `127.0.0.1:54322`, project stack `office-attendance-pwa`, no linked remote project |
| PostgreSQL | 17.12, healthy and accepting connections at inspection time |

Project containers identified by name and Compose project label `office-attendance-pwa`: database (`supabase_db_office-attendance-pwa`, healthy), Auth (healthy), REST/PostgREST (up), Realtime (healthy), Storage (healthy), Studio (healthy), pg-meta (healthy), Kong (healthy), Analytics (healthy), Edge Runtime (exited 15), and Vector (restarting). Supabase CLI also reported imgproxy and pooler stopped. Two stopped `enterprise-assistant-*` containers belonged to a different Compose project and were not treated as part of this stack.

At initial inspection the local database contained 2 profiles and 0 attendance sessions. No names, emails, or row contents were emitted. The SQL regression suite uses transaction/rollback fixtures; no reset, truncation, or intentional application-row change was run.

## Backup

Before migration application, I backed up all three connectable databases and PostgreSQL globals. Archive contents were non-empty and inspectable using `pg_restore -l`; the main archive showed application tables, table data, migration history, ACL entries, default ACLs, and ownership. The globals dump contained role definitions and memberships. Sizes and SHA-256 values are recorded in [the backup README](supabase/backups/phase4k10_20261209/README.txt).

Backup directory: `C:\Users\rithi\Downloads\office-attendance-pwa\office-attendance-pwa\supabase\backups\phase4k10_20261209` (git-ignored). It contains `database_full.dump` (postgres), `database__supabase.dump`, `database_storage_vectors.dump`, `globals.sql`, and a post-migration privilege audit. These files contain local database backup material; do not commit or share them.

## Migration history and application

Before applying anything, `supabase migration list` showed the database applied through `20261209040000_designated_admin_role_reconciliation`. Exactly three repository files were pending. The dry run listed only:

- `20261209050000_security_audit_remediation.sql`
- `20261209060000_employee_admin_scoped_profile_api.sql`
- `20261209070000_audited_leave_overrides.sql`

After review and backup, the local CLI reported successful application of those three. SQL validation then found two issues and they were corrected with forward-only local migrations:

- `20261209080000_leave_override_owner_auth_grant.sql` attempted to grant the non-login leave owner access to Supabase's `auth` schema. The migration identity is not that schema's owner; PostgreSQL warned that no privilege was granted.
- `20261209090000_leave_override_claim_actor.sql` removes the `auth.uid()` schema dependency from the audited leave functions. They bind the actor to the verified PostgREST JWT subject setting, retain server-side active-admin checks, and keep the restricted non-login owner and fixed search path.
- `20261209100000_restore_device_challenge_retention.sql` restores 30-day challenge and 400-day security-audit cleanup that had been omitted when the Phase 4K.6 challenge function was replaced.

Each correction had a dry run showing only itself as pending, then the local CLI reported successful application. No staging or production target was selected. A final migration-history read was attempted after SQL testing, but the local database endpoint then refused the connection (`ECONNREFUSED 127.0.0.1:54322`). Thus the individual apply commands succeeded, but the last post-apply history re-read and live stack-health check remain unconfirmed.

## Effective privilege audit

The SELECT-only `supabase/snippets/phase_4k8_executor_privilege_audit.sql` ran successfully and its output is saved at `supabase/backups/phase4k10_20261209/privilege_audit.txt`.

- `employee_admin_executor`: login role, no superuser/database/role creation/replication/BYPASSRLS flags, no memberships, no schema CREATE rights, and no direct table access. The only callable application function is `public.employee_admin_profile_api(...)`; effective execution is true for this role and false for `service_role`, `authenticated`, and `anon`. That function is SECURITY DEFINER, owned by `postgres`, with fixed `pg_catalog, public, auth` search path and a `session_user='employee_admin_executor'` guard.
- `attendance_executor`: login role with the same restricted role attributes and no memberships or direct table access. It has direct grants on exactly nine SECURITY DEFINER `device_server_*` functions. It has no device-private schema usage and no PUBLIC-executable SECURITY DEFINER functions were callable by either executor. Sequence privileges are included in the saved SELECT-only audit output.
- The audit SQL confirmed 0 direct application table privileges for both executors. The employee-admin role credential was not provisioned. The Edge Runtime was stopped, so employee-admin and device-security HTTP/Edge end-to-end calls were not possible.
- The report-worker suite ran with its mocks. A live worker connection was not attempted or provisioned; its local login credential remains an operational prerequisite.

## SQL test results

Full command: `supabase test db supabase/tests`.

- **147 assertions passed, 6 failed, 51 did not run** (153 assertions executed; 204 planned across the 11 files).
- Passing suites: attendance executor (31), leave override (23), device security (23), employee administration (15), Phase 4K.6 remediation (10), email/admin serialization (12), reporting security (21), and self-service profile (5). The leave suite passed **23/23**, including admin-only approval, self-approval rejection, date boundaries, overlap rejection, revocation audit, and punch-history preservation.
- `admin_role_workflow.test.sql`: 7 passed, 6 failed. This local DB already has an active admin; its fixtures add another admin and then fail the production rule that only the sole active admin can bootstrap designation. The resulting follow-on assertions cascade.
- `reporting_metric.test.sql` and `reporting_workflow.test.sql`: their bootstrap step hit the same active-admin guard before pgTAP assertions ran. Their 11 and 40 planned assertions respectively did not run. No real profile rows were changed to force these fixtures through.

## Application and Phase 4K.9 checks

- `npm test`: 34 passed, 0 failed.
- `npm run build`: passed; inspected production assets contain no synthetic demo employee names or demo module markers.
- Reporting worker: `python -m unittest discover -s tests -v` passed, 38 tests. These are mocked/unit tests, not live database access.
- Demo-data tests verify deterministic output, exactly four `example.invalid` employees, 30 consecutive days, date grouping, incomplete-duration handling, filtered CSV, and no connection to real report queries. The demo remains in-memory and the production bundle excludes it.
- Feedback-scope regression test passed. This is a unit test of scope selection; no browser screenshot or full interactive page test was captured.
- Device security SQL tests pass. WebAuthn enrollment, invitation flows, and attendance commit were not exercised through the Edge Functions because Edge Runtime is stopped and no executor passwords were provisioned. No mobile physical-device verification was performed.

## Remaining work and limits

- Authenticated Team & Reports is not yet integrated with the synthetic analytics workspace.
- Admin leave approval/revocation UI and organization calendar/leave policy remain undefined.
- Run the three admin/bootstrap-related SQL suites against a clean fixture database or make their fixtures independent of the existing active admin; do not deactivate or overwrite the real local profile to make them pass.
- Restart/diagnose local Edge Runtime and Vector, then perform the end-to-end onboarding, email synchronization, employee administration, device, and attendance tests after verifying database-role permissions and arranging local-only credentials.
- Capture manager-facing dashboard screenshots and physically test Android/iOS WebAuthn.
- Keep all changes local; no staging/production migration, deployment, commit, or push occurred.

## Credential-output handling

One `supabase status` invocation returned one-line machine-readable output containing local development credential fields; the attempted line filter did not redact fields embedded in that JSON object. Those values are not reproduced here and were not written to repository files. Because they appeared in a tool result, rotate local-only development credentials if those defaults are not disposable. No production credentials were accessed.
