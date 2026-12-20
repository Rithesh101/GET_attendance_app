# Staging Supabase database and Auth setup

This procedure targets a newly created, empty Supabase staging project only. Do not link, reset, or migrate production. Use the approved project URL/ref in operator tooling; never include credentials in command history or logs.

## 1. Create and configure project

1. Create a new Supabase project under the approved staging organization with a unique project name/ref, region, strong database password, owner access controls, backups and retention appropriate for test data. Record project URL/ref in the approved staging secret inventory.
2. Confirm the project is empty and has no production Auth users or application rows. Do not import production data.
3. Enable PostGIS in Database → Extensions. Migration `001_initial.sql` also runs `create extension if not exists postgis with schema extensions`; verify the hosted extension placement supports that statement.
4. Configure Auth Email provider; public signup disabled. Choose email confirmation policy suitable for invitation acceptance (test invitation links on actual mobile clients). Set password minimum 8 and lower/upper/digits to align with `supabase/config.jsonc`. Keep secure recovery and rate limits enabled. Set Site URL to the final staging origin, and an exact redirect allowlist for the origin plus `/reset-password` and only the invite/accept paths actually used. Do not use wildcard origins.
5. Choose Auth SMTP separately from `ATTENDANCE_SMTP_*` and worker SMTP. For real invite/recovery testing, use a dedicated staging sender and controlled recipient mailbox. Otherwise use a supported test inbox without routing to real employees. Review invite/recovery templates and link redirects.

## 2. Migration order

The repository has `supabase/config.jsonc`; the installed repository CLI is 3.5.0 and supports this format. Use `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md` for explicit hosted targeting. Do not run `supabase link` or `db reset`. For the fresh staging DB, use the reviewed migration process chosen by the DB owner, apply each migration once, in this exact lexicographic filename order, and capture version/checksum and success for each:

```text
001_initial.sql
002_geofence_reload_and_gps_fix.sql
003_attendance_reporting_index.sql
20261208010000_reporting_roles_and_private_schema.sql
20261208010100_inactive_email_approval_history.sql
20261208010200_designated_admin_configuration.sql
20261208010300_delivery_ledger.sql
20261208010400_reporting_claim_and_query_functions.sql
20261208010450_approval_and_delivery_runtime_functions.sql
20261208010500_reporting_function_privileges.sql
20261208010600_profile_email_and_approval_history_hardening.sql
20261208010700_auth_schema_usage.sql
20261208010800_jwt_actor_helper.sql
20261208010900_admin_worker_role_testability.sql
20261208011000_expired_claim_retry_backoff.sql
20261208011100_enqueue_period_touched_row_count.sql
20261208011200_employee_device_security.sql
20261208011300_revoke_direct_attendance_table_writes.sql
20261208011400_device_challenge_retention.sql
20261208011500_attendance_executor_least_privilege.sql
20261209010000_self_service_profile_fields.sql
20261209020000_employee_administration.sql
20261209030000_profile_email_and_admin_serialization.sql
20261209040000_designated_admin_role_reconciliation.sql
20261209050000_security_audit_remediation.sql
20261209060000_employee_admin_scoped_profile_api.sql
20261209070000_audited_leave_overrides.sql
20261209080000_leave_override_owner_auth_grant.sql
20261209090000_leave_override_claim_actor.sql
20261209100000_restore_device_challenge_retention.sql
20261209110000_profile_write_privilege_hardening.sql
20261210120000_employee_admin_bootstrap_audit.sql
```

The first migration creates the core schema and PostGIS. Later migrations add reporting roles/private schema and functions, device security, least-privilege executors, profile/admin workflows and hardening. Do not cherry-pick or reorder. Some migrations create roles without passwords intentionally; set passwords after migrations through the database operator's secure interactive mechanism (e.g. `psql` `\password role_name` on a protected operator terminal) and store corresponding Edge Function/worker secrets separately. Do not place password literals in SQL, shell arguments or this repository.

For hosted migration commands, use `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md`. Supabase CLI 3.5.0 supports this JSONC config and explicit `--remote=<staging-ref>` targeting. Migration history and ordering must be reviewed before applying. Do not use `db reset`, bare/linked remote targeting, or any command that could target production.

## 3. Provision staging-only identities

1. Run migrations and inspect the created roles: `attendance_executor`, `employee_admin_executor`, `report_worker` (plus non-login API owner roles). Verify least privilege and function grants using `supabase/snippets/phase_4k8_executor_privilege_audit.sql`; inspect the entire audit result. Do not grant table access or relax any security checks.
2. Set unique random passwords for `attendance_executor` and `employee_admin_executor` via secure DB admin channel. Store only in staging Edge Function secret store as `ATTENDANCE_DB_PASSWORD` and `EMPLOYEE_ADMIN_DB_PASSWORD`; set corresponding user names exactly. `SUPABASE_DB_URL` must use the staging direct DB host (`db.<staging-ref>.supabase.co:5432`), staging DB name, TLS verify-full and the matching project. Confirm function checks bind host to staging `SUPABASE_URL`.
3. Provision unique `report_worker` password and place its DB URL only in staging worker credential store/file; SQL migration grants only its approved reporting RPCs. Never use Supabase service key or database owner account for the worker.
4. Follow `STAGING_ADMIN_BOOTSTRAP.md`. The audited singleton ledger migration and guarded owner-run SQL template passed disposable negative, rollback, success, repeat, and privilege checks. The README's direct profile INSERT is obsolete after profile-write hardening. Hosted bootstrap requires a confirmed manager Auth identity, an empty profiles table, verified staging owner context, and explicit deployment authorization.
5. Invite synthetic staging employees through the application. Use controlled inboxes and deliberately fabricated non-production names/details. Enroll staging devices only after the HTTPS hostname is final.

## 4. Hosted targeting and connectivity

Use `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md` for explicit `--remote=<staging-ref>` commands and verify the CLI Target output for each operation. Local Edge connectivity and executor checks now pass, but hosted direct TLS/network reachability and transaction-pooler compatibility remain unverified. Resolve the gates in `STAGING_DATABASE_CONNECTIVITY.md` before hosted deployment. The reporting worker can use direct IPv6-capable access or the exact Dashboard-provided IPv4 session-pooler URI, with `report_worker` retained as the login identity.

## 5. Validation gates

- Apply `supabase/tests/*.test.sql` with the established isolated SQL runner. The request reports 11 files / 217 assertions; 11 SQL test files are present in this checkout. The suite and assertion count were not rerun for this preparation.
- Run the real PostgreSQL executor integration only against a disposable staging/test DB according to `PHASE_4K13A_EXECUTOR_INTEGRATION.md`; it creates temporary users, audit/device rows and attendance data. Do not run against production or a manager's durable dataset.
- Confirm RLS on exposed tables, no direct authenticated attendance writes, executor `session_user` checks, SECURITY DEFINER ownership/search paths and effective grants (including PUBLIC) pass. Test employee and admin access separately.
- Confirm Auth invite, confirmation and password recovery links resolve only to staging HTTPS routes.
- Confirm staging DB has only synthetic users/data and there are no production project refs/hosts in build artifact, function secret configuration or worker credentials.

## 5. Geofence and test data

Have the manager define the permitted staging office polygon and GPS accuracy threshold through the admin UI at the test site. Do not copy production polygon or attendance. Use synthetic attendance events. Verify location permissions and expected boundary behavior on each target phone; location is a point-in-time browser reading, not attested location proof.
