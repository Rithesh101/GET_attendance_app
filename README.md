# Office Attendance PWA

A small internal attendance PWA for a team of up to 10 people. Employees sign in and punch in/out using a fresh high-accuracy browser location. The database validates the submitted position against an administrator-drawn office polygon before it creates or closes an attendance session.

> **Important limitation:** Browser GPS is not cryptographic proof of physical presence. A modified device can spoof coordinates. This design prevents ordinary out-of-bound punches and fails closed when accuracy is poor, but it is not equivalent to a managed-device attestation or biometric attendance terminal. Test it at the real office before using the records for payroll.

## Stack

- React + Vite frontend
- PWA manifest and service worker
- Supabase Auth + PostgreSQL + PostGIS
- Leaflet + OpenStreetMap tiles for drawing the perimeter
- Supabase SQL RPC for server-side validation and attendance writes

## Architecture

```text
Employee phone / desktop browser (PWA)
       |  Supabase Auth session + fresh GPS coordinates
       v
React app  -----------------------> Supabase Auth
       |
       | RPC: record_attendance(action, lat, lng, accuracy, captured_at)
       v
Postgres function (SECURITY DEFINER)
       |-- confirms authenticated active employee
       |-- rejects stale location readings (>45 seconds)
       |-- rejects accuracy worse than office threshold (default 15 m)
       |-- checks point is inside configured polygon
       |-- checks reported accuracy radius does not touch/cross polygon edge
       |-- enforces one open session per employee
       |-- uses database clock for official punch timestamp
       v
attendance_sessions (PostgreSQL + RLS)
       ^
       | Admin-only reporting and polygon configuration
Single administrator dashboard
```

The browser never writes attendance rows directly. RLS has no client insert/update/delete policy on `attendance_sessions`; all writes go through the database RPC. The browser sends the coordinates it received, but the database—not the browser—decides whether they pass the configured checks and generates the official timestamp.

## Database model

| Table | Purpose |
|---|---|
| `profiles` | One profile per Supabase Auth user; name, email, department, role, active flag |
| `office_geofences` | Single active office polygon (PostGIS geometry), office name and max GPS accuracy |
| `attendance_sessions` | One row per work session with punch-in/out timestamps and coordinates/accuracy |

A partial unique index ensures an employee cannot have two simultaneously open sessions. The database function rejects punch-out when no open session exists and punch-in when one is already open.

## Geofence validation rules

Defaults in this starter:

1. Employee must be authenticated and have an active `profiles` row.
2. Browser requests a fresh high-accuracy reading (`enableHighAccuracy: true`, `maximumAge: 0`, timeout 20 seconds).
3. Reading must be no more than 45 seconds old when it reaches the database.
4. GPS accuracy must be at or better than the office setting (default ±15 m; admin can choose 10, 15, 20 or 30 m in the UI; database accepts 5–100 m).
5. Point must be covered by the office polygon.
6. Distance from the reported point to the polygon boundary must be at least the reported accuracy radius. This is a conservative fail-closed approximation: if the uncertainty radius reaches the boundary, the punch is rejected.
7. Database `clock_timestamp()` is used for the official attendance time. Client clock is not used as the punch timestamp.
8. If any validation fails, the function raises an error and creates/updates no attendance session.

GPS accuracy is an estimate, not a guaranteed error bound. Tall buildings, indoor positioning, device settings and spoofing can affect results. A strict boundary may reject legitimate employees near walls or where indoor GPS is weak. Tune the accuracy threshold only after on-site tests; widening it increases false-accept risk.

## Setup

### Password recovery and invite-only Auth

The local Supabase Auth configuration disables public signup and requires passwords of at least 8 characters with lowercase, uppercase, and numeric characters. Existing users can still sign in. Password recovery uses Supabase Auth `resetPasswordForEmail` and `updateUser`; the app does not keep passwords or reset tokens in application tables. The recovery redirect is derived from the current app origin and targets `/reset-password`.

For local development, Auth emails are captured by the local Mailpit-compatible SMTP inbox configured by Supabase (`http://localhost:54324`). Start the local Supabase stack, request recovery from the login screen, open the captured message, and complete the reset on the same localhost origin. Local redirect allowlists cover localhost and 127.0.0.1 on port 5173. Before any hosted use, add the exact HTTPS app URL and its `/reset-password` route to that project's Auth redirect allowlist and set its site URL separately; do not copy the local URL into production settings. Configure Auth SMTP using Supabase Auth SMTP settings and secret environment references, independent from the reporting worker's SMTP credentials. Never place SMTP credentials in `VITE_*` variables.

Public Auth signup is disabled locally. Administrators create invitations from the **Employees** directory. The server creates an Auth invitation and a pending employee record; the employee sets a password from the email link, and the profile becomes active only after Auth confirms the email and the invitation is accepted. Invitations expire after one hour. Role changes and account activation changes require a reason and are written to an append-only admin audit table. Deactivation preserves attendance history and revokes active attendance devices.

The forward migration `20261209110000_profile_write_privilege_hardening.sql` revokes direct `INSERT` and `DELETE` on `public.profiles` from browser roles and PUBLIC; apply it and verify effective grants before staging. Employee creation and activation use the scoped invitation acceptance API; role and activation changes use the audited administrator RPCs. Self-service updates remain limited to the employee's name and department. Profile deletion is unsupported: attendance, invitation, device and audit history intentionally retain profile references. Deactivate an employee through the audited activation RPC instead.

The `device-security` Edge Function requires `ATTENDANCE_DB_USER=attendance_executor` and verifies PostgreSQL `session_user` before each allowlisted attendance RPC. Hosted connections must use the direct matching `db.<project-ref>.supabase.co:5432` endpoint and verified TLS (`sslmode=verify-full`). Plaintext is accepted only for explicitly configured loopback local development endpoints. Keep `ATTENDANCE_DB_PASSWORD` and the database URL in the Edge Function secret store; never expose them as frontend `VITE_*` values.

### Phase 4K.4 mobile and runtime notes

See [the mobile test matrix](PHASE_4K4_MOBILE_TEST_MATRIX.md) and [Edge Runtime investigation](PHASE_4K4_EDGE_RUNTIME_INVESTIGATION.md). No production host has been configured or changed by this work.

### 1. Create Supabase project

For the manager demonstration, use the staging-only setup and explicit project targeting in [the staging database setup](deployment/staging/STAGING_DATABASE_SETUP.md) and [hosted deployment runbook](deployment/staging/STAGING_HOSTED_SUPABASE_DEPLOYMENT.md). Do not create, link, or modify a hosted project until the staging project identity and deployment authorization are confirmed.

### 2. Create the initial administrator account

Do not create a profile with a direct `INSERT`; profile-write privileges are hardened and that former example is obsolete. The first administrator must have a confirmed staging Auth identity and be provisioned with the audited, guarded owner transaction in [STAGING_ADMIN_BOOTSTRAP.md](deployment/staging/STAGING_ADMIN_BOOTSTRAP.md). Do not use this procedure against production or a non-empty project. Use the Employees directory to invite later employees. Never expose the Supabase service-role key in the frontend.

### 3. Configure and run the app

```bash
cp .env.example .env
# Edit .env with your Supabase URL and publishable/anon key
npm install
npm run dev
```

Open the Vite URL, sign in as the administrator, and use **Office boundary**. Click at least three points around the permitted building perimeter in order, then save. The app closes the polygon automatically. Use the map's zoom controls for accuracy. The map tiles require an internet connection and OpenStreetMap attribution is included.

### 4. Deploy and install as a PWA

Deploy the Vite `dist` folder to an HTTPS static host (Cloudflare Pages is one option):

```bash
npm run build
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build environment variables in the host. For a Git-connected Cloudflare Pages project, use build command `npm run build` and output directory `dist`. HTTPS is required for browser geolocation. On Android Chrome, open the deployed URL and choose **Install app** / **Add to Home screen**. On iPhone Safari, use **Share → Add to Home Screen**.

## Operational notes

- Location is requested only when the employee taps Punch in or Punch out. There is no background tracking.
- The app requires network access for sign-in and attendance RPC; offline punches are not queued because their location/time cannot be independently validated at the time of arrival.
- The service worker caches the basic app shell, not private attendance data.
- Reporting date boundaries use Asia/Kolkata. The admin monthly view and CSV use the same complete, paginated session query, filtered by punch-in timestamp in the selected month. The existing table RLS policy continues to scope employee reads to their own rows and admin reads to the team.
- The recent activity snapshots used by dashboard widgets remain bounded for responsiveness. They are not used to produce the selected-month report or its CSV export.
- The employee directory supports email invitation, pending/expired/failed state, invitation resend, name and department edits, audited role changes, activation/deactivation, and attendance history navigation. Employee role is assigned by the invitation flow and never taken from browser input.
- Dashboard date filters use Asia/Kolkata boundaries for day, week, month, and custom ranges. Admins can filter by employee and department and export the selected range; employee dashboards show their own sessions and a team comparison when authorized.
- Profile email changes use Supabase's verified email-change flow. The profile and reporting approval history synchronize only after Auth confirms the new email.
- Optional admin and employee action notifications are sent by the `employee-admin` Edge Function. Configure the SMTP secrets described in [the Phase 4K.5 staging guide](PHASE_4K5_STAGING.md); when SMTP is not configured, the portal records the notification as unavailable and the underlying action remains successful.
- A local reporting index migration is provided in `supabase/migrations/003_attendance_reporting_index.sql`; review and apply it through the approved database migration process when ready.
- For production use, add database backups/exports, audit logs for admin edits, rate limiting, device testing, privacy notice/consent and a documented attendance correction policy.

## Privacy and security

Collect only a one-time location at punch time. Tell employees what location is collected and why. Do not use the app for continuous tracking. RLS is enabled on all exposed tables. The frontend uses only the public/publishable key; the secret/service-role key must remain server-side. See Supabase's RLS documentation before changing policies.

## Device-bound attendance security (Phase 4K)

Migration `20261208011200_employee_device_security.sql` adds isolated credential, challenge, and audit tables in the unexposed `device_private` schema. It revokes the authenticated grant on the old `record_attendance()` RPC. Migration `20261208011300_revoke_direct_attendance_table_writes.sql` also removes direct attendance table DML grants while retaining authenticated reads. Migration `20261208011400_device_challenge_retention.sql` prunes expired challenges after 30 days and audit events after 400 days on challenge issuance; device lifecycle history remains. Existing attendance rows and report queries remain intact. Attendance writes now require the `device-security` Edge Function to verify a WebAuthn assertion, then call the service-role-only `device_server_commit_attendance()` RPC. That transaction locks and consumes the matching employee/device/action challenge, rechecks the active device while holding its row lock, updates its signature counter, and calls the existing geofence-checked writer. A direct authenticated call to the legacy writer is denied after these migrations.

The function uses `@simplewebauthn/server` 14.1.0. Before running locally, set function secrets `APP_ORIGIN` (the exact app origin, no path) and `WEBAUTHN_RP_ID` (the matching hostname), along with the usual local Supabase runtime credentials. It also connects to PostgreSQL as the dedicated `attendance_executor` identity using `ATTENDANCE_DB_USER` and `ATTENDANCE_DB_PASSWORD`; provision this identity's password out of band and keep both values exclusively in the device-security Edge Function environment. Possession of this credential grants attendance-commit authority through its narrow RPC allowlist. It is never a browser credential. The Edge Function verifies WebAuthn before commit; PostgreSQL does not independently verify WebAuthn. Production must use HTTPS; browsers treat localhost as a secure development context. The RP ID and origin are deliberately not guessed from browser input. The function requires a valid signed-in Supabase user and rejects origin mismatches.

The `employee-admin` Edge Function uses a separate `employee_admin_executor` PostgreSQL login (`EMPLOYEE_ADMIN_DB_USER` and `EMPLOYEE_ADMIN_DB_PASSWORD`) for profile operations. That identity has no direct profile-table privileges and can call only the scoped, actor-checked profile API. Set its password out of band and only in the Edge Function environment. `service_role` retains only its separately required invitation and audit operations; it cannot directly access `public.profiles` or execute the scoped profile API.

Run the new migration on the local Supabase database, then serve the function with the local secrets configured. Build the frontend with the matching local API URL and publishable key. Do not apply the migration or deploy the function until reviewing the production domain and setting matching production function secrets. Existing `record_attendance()` calls from other clients will stop working by design.

For isolated end-to-end validation, `tests/deviceSecurity.local.integration.mjs` creates temporary users, generates controlled P-256 WebAuthn registration/assertion fixtures, and exercises the local Edge Function plus database. It refuses non-loopback Supabase URLs and requires the matching disposable database container name for the expiry test. Supply local-only `LOCAL_SUPABASE_URL`, `LOCAL_SUPABASE_ANON_KEY`, `LOCAL_SUPABASE_SERVICE_ROLE_KEY`, and `LOCAL_SUPABASE_DB_CONTAINER` in the test process; never write service credentials into source files. Run it only against a disposable project, then stop and remove that project's isolated volume. The test creates Auth users, credential rows, audit events, and one completed attendance session.

### Phase 4K.5 employee onboarding and staging configuration

Apply the Phase 4K.5 migrations using the reviewed, ordered Supabase migration process. Set local and staging Edge Function secrets using [the staging guide](PHASE_4K5_STAGING.md), including the exact app origin and SMTP settings if notifications are wanted. The frontend uses only the public key. Test invitation, verified email change, role changes, deactivation, dashboard filters, and notification delivery in staging before any production rollout. No production project or deployment is configured by this repository change.

The policy rejects WebAuthn credentials reporting backup eligibility or multi-device status. This is a cryptographic credential property and prevents synced passkeys from satisfying device enrollment. It does not prove legal identity, prove a particular phone model, or prevent a person from deliberately enrolling another eligible single-device authenticator. Registration requests platform attachment, but authenticator attachment and attestation without vendor attestation are not reliable hardware identity proofs. The employee must be identified by the administrator at approval time. WebAuthn verifies authenticator authorization. Browser GPS coordinates are supplied by the client and are not cryptographically authenticated by WebAuthn; the geofence validates the submitted coordinates, not their physical origin. Stronger physical-presence assurance requires a trusted terminal or managed-device/location-attestation approach.

| Platform | Expected API path | Phase 4K evidence |
|---|---|---|
| Android Chrome | Platform authenticator over HTTPS; PIN/biometric user verification | Not device-tested here; backup-eligible credentials are rejected |
| Android installed PWA | Same WebAuthn platform API as Chrome | Not device-tested here; must verify install context and authenticator behavior |
| iOS Safari | Platform authenticator over HTTPS; device passkey may be sync eligible | Not device-tested here; synced credentials are rejected |
| iOS installed PWA | WebAuthn availability follows installed Safari/WebKit behavior | Not device-tested here; must verify on target iOS versions |

HTTPS is required outside localhost. User verification can use a biometric or the phone's screen-lock PIN according to OS policy; the app receives no biometric data. A strict BE=0 rule may make a platform authenticator unavailable on some OS/account configurations. In that case enrollment fails closed; do not relax it to accept a synced credential. Test Android Chrome, Android PWA, iOS Safari, and iOS PWA separately on the organization's supported devices before rollout.

### Phase 4K local checks and rollout

The current developer environment must have Docker Desktop and a running local Supabase stack for database migration and SQL tests. Run `supabase db push --local`, `supabase functions serve device-security`, `npm test`, and `npm run build` after configuring the local stack. Never use a production project reference for these commands. Review the SQL grants and Edge Function environment separately before deployment; set the exact app origin/RP ID, apply the migration through the approved database release process, deploy the function, then deploy the frontend. Do not deploy the frontend before the migration and function because the old attendance RPC grant is removed.
