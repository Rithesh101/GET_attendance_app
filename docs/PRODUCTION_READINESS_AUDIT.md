# Production Readiness Audit — Office Attendance PWA

**Audit date:** 2026-12-21  
**Scope:** GET_attendance Office Attendance PWA only  
**Repository:** `Rithesh101/GET_attendance_app`  
**Working branch:** `codex/device-security-controlled-enrollment-2026-12-21`  
**PR:** [#5 — Controlled device-security enrollment rollout](https://github.com/Rithesh101/GET_attendance_app/pull/5)

## Executive decision

**Not production-release-ready yet.** The frontend and several backend capabilities are present in the staging environment, but production is behind staging in schema, Edge Functions, and device-security infrastructure. The correct next step is a staged backend and frontend release in enrollment mode, followed by a separately approved device-enforcement cutover.

No production database, Edge Function, secret, Cloudflare Pages deployment, VM service, or attendance setting was changed during this audit.

## Verified environment comparison

| Area | Staging | Production |
|---|---|---|
| Supabase project | `irsmmxgwzvoxlsmolhjk` | `hvncsmosxmyrnrwrouao` |
| Project health | ACTIVE_HEALTHY | ACTIVE_HEALTHY |
| Reporting migrations | Present | Present |
| Employee administration schema | Present | Not present in migration ledger/schema inventory |
| Device-private schema and tables | Present | Not present |
| Guarded enrollment RPC | Present | Not present |
| Device-security Edge Function | ACTIVE, version 24 | Not deployed |
| Employee-admin Edge Function | ACTIVE, version 7 | Not deployed |
| Original attendance RPC | Authenticated direct execute revoked in staging | Authenticated direct execute currently available |
| Attendance history | Present | Present |

Production's migration ledger currently records the reporting foundation through the 2026-12-08 reporting migrations, with ledger versions recorded as 2026-12-20 timestamps. Staging contains additional employee administration, device-security, leave, dashboard, and guarded-enrollment migrations. The baseline migrations 001–003 are not recorded in the production ledger even though core baseline tables exist. Do not blindly replay or mark those baseline migrations as applied.

## Release-blocking findings

### 1. Production backend is behind the frontend

Production does not yet have the employee invitation/admin backend, device tables/functions, guarded enrollment RPC, or corresponding Edge Functions. Deploying the current frontend against production before installing its reviewed backend dependencies will produce broken admin/device workflows.

### 2. Direct attendance RPC is still callable in production

The production security advisor confirms that authenticated users can execute `public.record_attendance(...)`. This remains the legacy GPS attendance path. It must be revoked as part of the device-security infrastructure installation, not deferred while relying only on frontend routing.

**Correction committed on the working branch:** migration `20261208011200_employee_device_security.sql` now revokes execution of the original RPC from `public`, `anon`, `authenticated`, and `service_role`. During enrollment, the frontend must use only `record_attendance_enrollment(...)`; its SECURITY DEFINER wrapper checks device state and delegates internally to the strict GPS/geofence RPC only for eligible first-time enrollment accounts. The separate final enforcement migration remains a later cutover step.

### 3. Device enrollment is not yet validated end-to-end

The Android passkey prompt completes, but the server rejects registration. The currently deployed verifier requires a platform authenticator with user verification and rejects credentials whose WebAuthn device type is not `singleDevice`. Staging schema also retains `device_type`, `backup_eligible`, and `backed_up` fields.

This is not sufficient evidence to declare the phone faulty. The actual credential metadata and verifier exception must be captured safely. Do not weaken the device policy or enable synchronized credentials without an explicit security decision. Enrollment remains a staging issue and does not need to block preparation of unrelated features.

### 4. Production device executor is not provisioned

The device-security Edge Function uses a dedicated direct-Postgres login `attendance_executor`, not the service-role key, and requires a secure out-of-band password plus a verified direct database TLS connection. Production does not yet have this device-security role/function rollout. Do not put credentials in SQL, Git, logs, or chat.

### 5. Employee-admin executor and configuration also need production rollout

The employee-admin backend uses its own scoped database executor and Edge Function. Production must receive the reviewed migrations, dedicated executor credentials, and Edge Function configuration before employee directory, invitations, activation/deactivation, role changes, and email synchronization can be considered ready.

### 6. CI trigger coverage was incomplete

The release workflow originally triggered only for frontend/scripts/tests/package changes. SQL migrations and Edge Function changes under `supabase/**` did not trigger the same release checks. **Correction committed:** the workflow now also triggers for `supabase/**` and `docs/**`. This does not replace database integration tests; it ensures changes at least trigger the existing Node test and production-build job.

## Security-advisor observations

The Supabase advisor checks completed for both projects. No critical-severity findings were returned by the queried checks. Warning-level findings remain:

- Leaked-password protection is disabled in both environments. Enable it after reviewing user impact and Auth settings.
- SECURITY DEFINER RPCs are executable by authenticated users. This is not automatically a vulnerability: several are intentional, role-checking application entry points. Each function must be reviewed for its internal authorization checks and explicit grants before deciding whether to revoke it.
- Multiple permissive RLS policies and auth-function per-row evaluation warnings exist. Review for correctness and query performance; do not blindly delete or rewrite policies.

Production's warning list specifically includes the legacy `record_attendance` function. The device-security rollout must address that direct path as described above.

## Required production rollout sequence

### Gate A — Code and migration preflight

- [ ] Confirm latest branch SHA and CI run on that exact SHA.
- [ ] Review complete PR diff and all changed SQL.
- [ ] Compare every migration with production's actual schema, function signatures, grants, RLS policies, extensions, and migration ledger.
- [ ] Resolve baseline migration-ledger drift without replaying baseline DDL.
- [ ] Validate employee-admin and device-security migrations in a clean disposable Supabase environment.
- [ ] Run Node tests and production build; add/execute SQL integration tests for both enrollment and enforcement states.
- [ ] Verify the guarded enrollment wrapper blocks ACTIVE, REJECTED, and REVOKED devices and permits only no-device/first-pending users.
- [ ] Confirm no direct authenticated call to the original attendance RPC remains after device infrastructure is installed.

### Gate B — Production backend installation (no final enforcement)

- [ ] Take and verify a recoverable production backup/export.
- [ ] Provision `employee_admin_executor` and `attendance_executor` credentials out of band.
- [ ] Confirm both identities have only their explicit RPC allowlists and no direct table rights.
- [ ] Test direct PostgreSQL endpoint connectivity from the hosted Edge Function environment with TLS verification.
- [ ] Apply the reviewed employee-admin and device-security infrastructure migrations in dependency order.
- [ ] Deploy employee-admin and device-security Edge Functions with production-only secrets.
- [ ] Configure exact production `APP_ORIGIN` and WebAuthn RP ID for `https://get-attendance.duckdns.org`.
- [ ] Run safe health checks and designated test-account workflows.
- [ ] Confirm the guarded enrollment attendance path works for users without approved devices and WebAuthn is mandatory for users with ACTIVE devices.

### Gate C — Frontend release in enrollment mode

- [ ] Build with production Supabase URL/key and explicit `VITE_DEVICE_SECURITY_MODE=enrollment`.
- [ ] Verify the production build cannot accidentally target staging.
- [ ] Deploy to the approved production hosting target only after separate authorization.
- [ ] Validate login, employee directory, invitations, activation/deactivation, reports, leave, geofence, device management, and attendance.
- [ ] Confirm existing attendance history and scheduled report behavior are preserved.

### Gate D — Device enrollment and enforcement

- [ ] Resolve supported passkey behavior and validate Android and desktop.
- [ ] Enroll and approve 100% of active employees and administrators.
- [ ] Complete device-bound punch-in and punch-out tests for each active user.
- [ ] Test revocation, replacement, rejection, inactive-user blocking, challenge replay, invalid signature, poor GPS accuracy, and outside-geofence rejection.
- [ ] Communicate a separately agreed cutover window.
- [ ] Deploy enforced frontend mode and apply the final enforcement migration only after enrollment exit criteria are met.

## Rollback principles

- Before enforcement, rollback the frontend to the approved enrollment build if required; preserve all device and attendance history.
- Do not automatically re-enable direct legacy RPC execution after enforcement.
- Prefer rollback of the frontend or Edge Function while retaining server-side security boundaries.
- Any emergency legacy attendance exception requires explicit approval, a time limit, audit logging, and a communicated incident process.
- Do not change or restart the production VM service `office-attendance.service` as part of this Supabase/PWA rollout without a separate deployment plan and authorization.

## What this audit does not authorize

This audit does not authorize production migrations, production secrets/credentials, Edge Function deployment, Cloudflare/VM changes, production frontend deployment, or final enforcement. Those require separate approval after the corresponding gate is evidenced as passed.
