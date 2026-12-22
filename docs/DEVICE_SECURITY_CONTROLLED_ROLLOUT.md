# Device-Security Controlled Enrollment and Enforcement Runbook

Status: preparation only. No production database, Edge Function, frontend, VM, or email changes are authorized by this document.

## Decision

Use a controlled enrollment period followed by a separately scheduled enforcement cutover. Do not disable the existing attendance path during enrollment. The enforcement date/time is intentionally TBD and must be agreed with the administrators and communicated to employees.

Production app origin: https://get-attendance.duckdns.org  
Production Supabase project: hvncsmosxmyrnrwrouao (ap-southeast-2)

## Critical findings from the current release branch

1. The staging database already has migration 112 applied, and authenticated execution on `public.record_attendance(...)` is revoked there. The new forward migration `20261221120000_guarded_enrollment_attendance_rpc.sql` adds the enrollment-only wrapper `record_attendance_enrollment(...)`; it permits GPS/geofence attendance only when the employee has no device or only a pending first enrollment, and blocks ACTIVE, REJECTED, and REVOKED device states.
2. The current `src/main.jsx` calls `verifyPunch()` unconditionally for every punch. The device panel already supports employee registration and admin approval, but there is no legacy/enrollment-mode fallback in this frontend revision. Deploying it before all users are enrolled would lock out employees who have not yet registered an approved device.
3. The Edge Function `device-security` is not deployed in production. Its database helper requires the dedicated `attendance_executor` login and currently validates a direct Supabase database hostname on port 5432 with TLS `verify-full`; it does not accept the Session Pooler hostname/qualified username used by the reporting worker. Direct endpoint reachability from the hosted Edge Function must be tested; do not assume the reporting worker's pooler configuration applies.
4. Migration `20261208011500_attendance_executor_least_privilege.sql` creates the executor role but intentionally does not set its password. Provision the password out of band, never in SQL, source control, logs, or chat.
5. Migration `20261208011300_revoke_direct_attendance_table_writes.sql` removes direct table writes from browser roles. Production already denies authenticated INSERT/UPDATE/DELETE on attendance_sessions, so verify actual production ACLs before applying and retain SELECT.
6. The Edge Function requires these settings: `APP_ORIGIN`, `WEBAUTHN_RP_ID`, `SUPABASE_DB_URL`, `ATTENDANCE_DB_USER`, `ATTENDANCE_DB_PASSWORD`, and Supabase's project URL/anon key settings (`SUPABASE_URL`, `SUPABASE_ANON_KEY` or supported publishable-key configuration). For production, APP_ORIGIN and RP ID must exactly match the deployed app origin/hostname. Do not log secret values.

## Required code changes before enrollment release

### A. Separate infrastructure installation from enforcement

- Edit migration 112 so it installs the device schema, constraints, RLS, and functions but does **not** revoke `authenticated` execution on the legacy `record_attendance(...)` RPC.
- Add a distinct, explicitly named enforcement migration for revoking legacy authenticated execution. Do not run this migration until the enforcement window.
- Keep the database's existing table-write restrictions; do not grant direct attendance table writes to make legacy attendance work.
- Keep the original `record_attendance(...)` unavailable to authenticated callers on environments where migration 112 already revoked it. During enrollment, expose only the guarded `record_attendance_enrollment(...)` wrapper to authenticated callers; it delegates to the existing strict GPS/geofence RPC only when the employee has no device or only a pending first enrollment.
- The guarded wrapper and device insert/status changes share a per-employee transaction advisory lock, preventing an approval/revocation from racing the enrollment fallback.
- Re-check migration dependencies and all grants/revokes in migration 115. Do not apply a migration based on filename/order alone; inspect the final SQL and compare with production ACLs.
- Do not rerun baseline `001_initial.sql` or `002_geofence_reload_and_gps_fix.sql`. Production already has the base objects, although its migration history did not record those baseline scripts.

### B. Add an explicit frontend rollout mode

Implement a typed/validated build-time setting with three modes:

- `legacy`: pre-enrollment baseline; existing attendance path only. Use only before device rollout.
- `enrollment`: show registration status and enrollment prompts. If an employee has an approved device, use WebAuthn device verification; if no approved device exists yet, allow the existing geofence-validated legacy punch path and clearly show that device enrollment is required before the announced deadline. Pending/rejected/revoked states must be explicit. Do not silently downgrade after a WebAuthn verification failure for a device that is already active.
- `enforced`: every punch must use the device-security Edge Function; no legacy fallback. If no approved device or the Edge Function is unavailable, fail closed with a clear message and administrator recovery instructions.

Never implement fallback based solely on a generic network/API error. Only the known no-approved-device state in enrollment mode may use the legacy path. The server-side enforcement migration is the final authority after cutover.

### C. Preserve admin enrollment and approval

- Ensure every active employee and every active administrator registers a platform authenticator.
- Admins must register and have their own device approved by another authorized admin before relying on device-bound attendance.
- Keep replacement behavior: the existing active device remains active while a replacement is pending; approving the replacement revokes the old device atomically.
- Admin device inventory must show pending, active, rejected, and revoked states, with audit history.
- Notifications are useful but are not the source of truth; administrators must be able to refresh and inspect device status in the app.

## Rollout sequence

### Stage 0 — Preflight and staging validation

1. Confirm the exact source branch/commit and clean diff; do not merge the broad production-prep branch wholesale into main.
2. Compare every planned migration with the live production schema, functions, grants, policies, and migration ledger. Production currently has the base objects but no recorded 001/002/003 migrations; do not blindly mark historical migrations applied.
3. Test the revised migrations from a clean local Supabase stack and against a disposable production-like project.
4. Run `npm test`, production build, SQL tests (`device_security.test.sql`, `attendance_executor.test.sql`), and the local WebAuthn integration suite. Keep the integration test restricted to an explicitly named local container.
5. Validate production Edge Function connectivity to the direct DB endpoint using synthetic health checks and a least-privilege executor session. Never print credentials or connection strings.
6. Test all frontend rollout modes and ensure the staging environment uses its own Supabase project, app origin, and credentials.

**Gate:** no production changes until all tests pass and the migration/rollback plan is reviewed.

### Stage 1 — Production infrastructure for enrollment (no enforcement)

1. Back up/export the relevant schema and confirm recovery access.
2. Provision the dedicated `attendance_executor` password through a secure out-of-band secret channel. Verify its session identity is exactly `attendance_executor`; it must have no table/sequence grants and only the allowlisted device RPC execution grants.
3. Apply only the reviewed, non-enforcement device schema/functions, guarded enrollment wrapper, and privilege migrations. Do not apply the enforcement migration.
4. Deploy `device-security` Edge Function with production-only secrets and exact APP_ORIGIN/RP ID.
5. Run a production-safe health/registration-options check, then complete a controlled test with a designated test/admin account. Confirm no attendance row is written by registration.
6. Confirm the old attendance path still works for a user without an approved device.

**Gate:** existing punch-in/out remains functional; registration and admin approval work; no production enforcement has been activated.

### Stage 2 — Controlled enrollment window

1. Release the frontend in `enrollment` mode.
2. Communicate the registration instructions and cutover date to all employees and administrators.
3. Employees register their usual office smartphone; an administrator approves each device.
4. Require every active administrator to enroll and be approved too.
5. Admins review the device inventory daily and follow up with pending/rejected requests.
6. Test actual device-bound punch-in and punch-out for each employee after approval. Confirm GPS boundary rejection still works.
7. Track only aggregate readiness: active employee/admin count, approved device count, pending count, rejected count, and test status. Do not export credential material or expose private keys.
8. Keep the legacy path available only for users who do not yet have an approved device. Do not silently fall back for active-device verification failures.

**Enrollment exit criteria:**
- 100% of active employees have one approved device.
- 100% of active administrators have one approved device.
- Each person has completed a successful device-bound punch-in and punch-out test, or an explicitly documented exception is resolved before enforcement.
- Admin approval and emergency revocation have been tested.
- All users have received the cutover notice and support instructions.

### Stage 3 — Scheduled enforcement cutover

The date/time must be agreed and communicated; do not infer it from the current date.

1. Announce a short maintenance window in IST. Ask employees to complete any open attendance session before the window and tell them when punching will briefly be unavailable.
2. Pause attendance actions during the final transition if needed; do not interrupt reporting or unrelated services.
3. Deploy the frontend in `enforced` mode.
4. Apply the separate enforcement migration that revokes authenticated execution on the legacy `record_attendance(...)` RPC. Confirm no authenticated/service role or unintended role retains a bypass path. Preserve only the dedicated Edge Function executor's allowlisted RPC path.
5. Verify the Edge Function and executor identity, then conduct an approved test punch-in and punch-out from the designated test account inside the geofence.
6. Verify an unregistered device, revoked device, replayed challenge, invalid signature, stale challenge, poor GPS accuracy, and outside-geofence attempt all fail without writing attendance.
7. Confirm normal employees can punch in/out and the admin can see the resulting rows.
8. Monitor Edge Function logs and attendance error reports closely after the window.

**Gate:** device-bound attendance works end-to-end and the legacy path is no longer executable by authenticated clients.

## Test matrix

- First enrollment: pending until admin approval; no attendance before approval in enforced mode.
- Admin approval/rejection: only authorized admins can act; action is audited.
- Replacement: existing approved device remains active while replacement is pending; approval atomically revokes old device.
- Revocation: revoked credential cannot obtain a valid attendance challenge.
- Cross-user credential reuse: rejected.
- Challenge: expired, consumed, replayed, or action-mismatched challenge rejected.
- WebAuthn: invalid signature, wrong origin/RP ID, missing user verification, unsupported backup-eligible credential rejected according to current implementation.
- GPS: inaccurate location, stale capture, outside polygon, and invalid coordinates rejected.
- Attendance integrity: one punch-in creates one session; punch-out closes the correct open session; retries do not create duplicate rows.
- Availability: registration/approval failures do not silently downgrade an active device to legacy attendance.
- Authorization: authenticated users cannot call device-server RPCs directly; only the dedicated executor can call the allowlist.

## Rollback and incident handling

- Before enforcement: revert the frontend to enrollment mode if necessary. Keep device records and audit history; do not drop the private schema or delete credentials.
- During cutover: if the new path is unhealthy, pause punches, diagnose, and use the documented emergency decision process. Do not automatically restore the legacy RPC.
- After enforcement: prefer fixing/rolling back the Edge Function or frontend while keeping database enforcement in place. Re-enabling legacy attendance is a security exception requiring explicit administrator approval, time limit, audit record, and a communicated incident notice.
- Never drop attendance history, device audit records, or production tables as a rollback shortcut.
- After recovery, repeat the full enforcement verification and close the exception.

## Production safety boundaries

This branch/runbook is preparation only. It does not authorize:
- applying any production migration;
- creating or rotating production DB passwords;
- deploying Supabase Edge Functions or changing secrets;
- deploying the frontend or changing Cloudflare Pages/VM configuration;
- disabling the legacy attendance RPC;
- scheduling the enforcement cutover or sending employee communications.

Each production mutation requires a separately approved change window and a recorded preflight/verification result.
