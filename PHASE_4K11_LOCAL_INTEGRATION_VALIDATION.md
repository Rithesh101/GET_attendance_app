# Phase 4K.11 — Local Integration Validation

Date: 2026-12-09 (Asia/Kolkata). Scope: local development only.

## Summary

This pass completed repository-side checks and reviewed the forward migrations. It did not regain access to Docker or PostgreSQL, so the live checks that depend on the local Supabase stack could not be completed. No database reset, data mutation, credential creation, deployment, commit, or push was performed.

## Migration history and authorization

The prior Phase 4K.10 record says the CLI reported successful application of migrations 20261209050000 through 20261209100000. A final history reread was already documented as failing with `ECONNREFUSED 127.0.0.1:54322`. In this pass, the ordinary sandbox could not open Docker Desktop's named pipe (`Access is denied`). The repository-local Supabase CLI also failed before connecting because it could not write its telemetry file under the user profile. Therefore PostgreSQL health, current endpoint reachability, migration-history rows, and any partially applied/untracked discrepancy remain unverified in this pass. No manual history edits were made.

Static review of 20261209080000 confirms it attempted to grant `USAGE` on `auth` and `EXECUTE` on `auth.uid()` to `attendance_admin_api_owner`. Phase 4K.10 recorded PostgreSQL warning that the migration identity lacked authority and the grant was not made. The later 20261209090000 migration replaces the leave RPC actor lookup with `current_setting('request.jwt.claim.sub', true)`, retains active-admin checks, and assigns the functions to the restricted non-login owner. That source no longer depends on an `auth` schema grant. The final live database definitions and effective ACLs could not be queried, so these are source-level findings, not catalog verification.

## SQL regression tests and fixture isolation

Historical Phase 4K.10 SQL results were: 147 passed, 6 failed, 51 not run (153 of 204 assertions executed across 11 files). Passing suites: `attendance_executor` 31/31; `leave_override` 23/23; `device_security` 23/23; `employee_administration` 15/15; `phase4k6_security_remediation` 10/10; `profile_email_and_admin_serialization` 12/12; `reporting_security` 21/21; `self_service_profile` 5/5. `admin_role_workflow` had 7 pass and 6 fail. `reporting_metric` (11 planned) and `reporting_workflow` (40 planned) stopped before assertions. The recorded common cause was the pre-existing active admin violating bootstrap fixtures' sole-active-admin assumption.

I inspected `admin_role_workflow.test.sql`: it inserts synthetic Auth/profile rows but calls production RPCs against the shared `public.profiles` and global designated-admin configuration. Its `BEGIN`/`ROLLBACK` bounds test writes, but do not isolate reads from existing application rows. The reporting suites have the same global-state coupling. Making those tests pass by bypassing the sole-admin guard, altering the real admin, or changing expected security behavior would be unsafe. Proper resolution needs an isolated disposable Supabase database/project (or a test architecture that injects truly isolated state); this environment currently cannot access Docker/PostgreSQL. Consequently, the six failed assertions were not resolved and the 51 skipped assertions were not run in this pass. No SQL suites were reported as newly passed.

## Edge Runtime and function availability

The prior Phase 4K.10 observation was Edge Runtime exited with code 15 and Vector restarting. Current container status and logs could not be obtained because Docker's named pipe is denied to the sandbox. The relationship between Edge Runtime and Vector is unknown; no root cause can be established from current evidence. Supabase CLI service start/restart was not attempted because the CLI could not initialize its telemetry file and Docker access is unavailable. Source directories exist for `employee-admin` and `device-security`, but serving/type checks were not run. No local Edge env file or matching executor/database environment variables were found by name-only inspection. Secret values were not read or emitted.

## Employee administration and attendance integration

No dedicated `employee_admin_executor` password was provisioned. Per the requested order, connection tests were not attempted before live role/permission verification. Thus direct PostgreSQL/TLS/session-user/scoped-API/direct-table-denial/unrelated-function-denial/timeout/release checks and actual Edge Function-path tests remain unrun.

No disposable Auth accounts or local mail-flow tests were created. Employee directory, invitation creation/email/acceptance, confirmed-email synchronization, profile activation/editing, role changes, deactivation, unauthorized admin-creation rejection, and live audit-record checks remain unrun. Existing administrator and original profile data were not touched in this pass; no current database read was available to independently reconfirm their state.

Device enrollment, WebAuthn registration verification, public-key storage, device status, punch challenge/signature/replay/revocation checks, attendance commit/duplicate prevention/geofence checks, and atomic challenge consumption were not exercised through the Edge Functions. Prior SQL suite results are regression tests only; they are not live Edge integration. No physical Android/iOS validation was performed.

## Leave, reporting, and demo data

Phase 4K.10 recorded 23/23 leave SQL assertions passed, covering admin-only approval, self-approval rejection, range validation, overlap rejection, revocation audit, and preservation of punch history. That prior result is not a fresh live run. This pass did not exercise leave approval/revocation against the database. The Phase 4K.9 demo dataset is explicitly synthetic/in-memory; its absence labels are illustrative classifications, not organization policy.

The report-worker database login was not configured, and no live database integration was attempted. Period selection, employee isolation, designated-admin access, inactive-email approval, delivery ledger, retry behavior, and exclusion of demo data from live reports remain unverified live. Worker unit tests below are mocked/local tests only.

## Verification performed in this pass

- `npm test`: 34 passed, 0 failed.
- `npm run build`: passed (Vite production build).
- `python -m unittest discover -s tests -v` from `reporting-worker`: 38 passed, 0 failed. These are unit/mocked tests, not live database integration.
- `git diff --check`: passed; Git emitted only existing LF-to-CRLF conversion warnings for modified files.
- Supabase migration history command: blocked before DB connection by telemetry-file permission error. A prior Phase 4K.10 endpoint attempt returned `ECONNREFUSED`.
- Edge Function type/syntax check: not run; runtime/toolchain was unavailable in the accessible shell.
- SQL regression suites: not rerun because Docker/PostgreSQL was inaccessible.

## Data preservation and remaining blockers

No reset, cleanup, SQL mutation, test fixture execution, deletion, or overwrite was performed during this pass. The active administrator and existing records were therefore not modified by these actions. Independent live confirmation is still pending because the database could not be queried.

To close Phase 4K.11, restore approved local Docker/Supabase CLI access, verify the actual migration catalog and executor grants, then run SQL suites against a disposable isolated local database with rollback fixtures. Only after verifying executor identity and least-privilege grants should local-only credentials be configured for Edge integration. Remaining checks include Edge Runtime/Vector logs and recovery, employee onboarding and mail flow, device/WebAuthn and attendance commit/replay/geofence integration, leave workflow live validation, and restricted reporting-worker database integration. Staging blockers include all of these unverified live paths; no staging or production access was used.
