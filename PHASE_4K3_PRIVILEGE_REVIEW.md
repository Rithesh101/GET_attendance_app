# Phase 4K.3 privilege architecture review

## Existing primary-local architecture (observed)

```mermaid
flowchart LR
  Browser[Employee browser + user JWT] -->|JWT verified by Auth| Edge[device-security Edge Function]
  Edge -->|anon key + user JWT: auth.getUser| Auth[Supabase Auth]
  Edge -->|service_role key: nine device_server_* RPCs| REST[PostgREST]
  REST -->|service_role; BYPASSRLS| DB[(PostgreSQL)]
  DB -->|SECURITY DEFINER, owner postgres| AppTables[profiles / attendance / geofence / device_private]
  Worker[report_worker login] -->|narrow reporting_private RPC grants| DB
```

`service_role` is not a superuser and cannot log in, but it has `BYPASSRLS` and
all table privileges on `public.profiles`, `public.attendance_sessions`, and
`public.office_geofences`. The Edge Function's only Postgres operations are
these nine RPCs:

| RPC | Parameters derived from | Purpose |
| --- | --- | --- |
| `device_server_profile` | Verified Auth user ID | Check active employee profile and display name |
| `device_server_issue_challenge` | Verified Auth user ID, server-validated ceremony/action | Issue registration or attendance challenge |
| `device_server_registration_challenge` | Verified Auth user ID, request challenge ID | Load and validate registration challenge |
| `device_server_attendance_challenge` | Verified Auth user ID, request challenge ID | Load and validate attendance challenge |
| `device_server_credential` | Verified Auth user ID, challenge-bound device ID | Load public credential for verification |
| `device_server_audit` | Verified Auth user ID, server-selected event | Audit rejected/unsupported ceremony |
| `device_server_fail_challenge` | Verified Auth user ID and request challenge ID | Consume failed challenge |
| `device_server_store_registration` | Verified Auth user ID and verified WebAuthn result | Store a pending credential |
| `device_server_commit_attendance` | Verified Auth user ID, challenge, verified assertion result | Atomically recheck device/challenge and write attendance |

All nine are `SECURITY DEFINER`, owned by `postgres`, and have a fixed
`search_path`. Authenticated users cannot execute them. Device administration
remains on user-JWT `manage_employee_device`, which checks the caller's admin
profile. The `report_worker` login has no direct application table access and
uses only its existing reporting RPC grants. `authenticator` is the standard
PostgREST role-switcher and is not used by this Edge Function's database calls.

## Proposed architecture

```mermaid
flowchart LR
  Browser[Employee browser + user JWT] -->|JWT verified by Auth| Edge[device-security Edge Function]
  Edge -->|anon key + user JWT: auth.getUser| Auth[Supabase Auth]
  Edge -->|attendance_executor login over Postgres TLS| DB[(PostgreSQL)]
  DB -->|only nine EXECUTE grants; no table grants / no BYPASSRLS| Exec[attendance_executor]
  Exec -->|SECURITY DEFINER, owner postgres| AppTables[Device RPCs; narrowly scoped table work]
  Worker[report_worker login] -->|unchanged narrow reporting RPC grants| DB
```

The new login will be `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`,
`NOREPLICATION`, `NOBYPASSRLS`, and `NOINHERIT`, with no role memberships.
It receives `CONNECT` to the application database, `USAGE` on `public`,
`EXECUTE` on the nine listed RPCs, and no direct table, sequence, schema-private,
role-management, or reporting-worker privileges. Its password is provisioned
outside migrations and held only by the Edge runtime. The function will use
Supabase's supported direct Postgres connection mechanism, replacing the
username/password in the runtime's `SUPABASE_DB_URL` with this dedicated login.
It will no longer initialize or call a service-role Supabase client.

## Exact privilege differences

| Capability | Current Edge DB identity (`service_role`) | Proposed (`attendance_executor`) |
| --- | --- | --- |
| Superuser / create role / create database | No | No |
| `BYPASSRLS` | Yes | No |
| Direct `profiles` access | Full table DML | None |
| Direct `attendance_sessions` access | Full table DML | None |
| Direct `office_geofences` access | Full table DML | None |
| Direct `device_private` access | None through table grants | None |
| Approved device RPCs | Execute | Execute |
| Other public RPCs | Broad built-in service role behavior | No effective execute grant (verified in a rolled-back role POC) |
| Reporting worker role/configuration/ledger | No project-specific grants | None |
| Existing `report_worker` grants | Not applicable | Unchanged |

The migration removes `service_role` access only to the three listed public
tables, the legacy attendance writer, and the nine device server RPCs. Repository
inspection found the reporting worker uses its separate `report_worker` login;
that role and its grants are unchanged. Other `service_role` table and function
permissions are not modified. Authenticated and anon grants are also unchanged.

## Attack scenarios and residual risk

The dedicated credential prevents a leaked or misused attendance DB credential
from directly reading or modifying profiles, attendance rows, geofences, device
tables, reporting data, or role configuration, and prevents RLS bypass. It also
prevents using this credential to call unrelated application RPCs. Device
approval remains an authenticated-admin-only operation.

The credential still permits the nine approved RPCs. A fully compromised Edge
runtime could call those functions with arbitrary employee IDs; in particular,
the database trusts the Edge Function to call the commit RPC only after
cryptographic WebAuthn verification. This remains the trusted-server boundary
of the existing design. The credential does not enable a client holding only a
user JWT to call those functions.

## Compatibility and operational risks

- Direct Edge-to-Postgres is supported by Supabase, but connection URL host,
  TLS mode, database name, and pool behavior must be verified in each runtime.
- The dedicated login password must be installed as an Edge secret and rotated
  independently of migrations. It must never enter frontend `VITE_*` config,
  committed source, API responses, or logs.
- Direct DB calls bypass PostgREST. Each function call must remain a fixed,
  parameterized SQL statement; no request field may become SQL text.
- Function owners, fixed `search_path`, and explicit ACLs must be rechecked after
  migration. Reporting worker access must be regression-tested.
- This phase validates the local primary environment only. Production
  connection provisioning and mobile platform compatibility remain separate.

## Local provisioning

After the migration, provision a high-entropy password for the login role and
set `ATTENDANCE_DB_USER=attendance_executor` and
`ATTENDANCE_DB_PASSWORD=<secret>` in the local Edge environment. Do not put
either value in client-side Vite variables or a tracked file. Hosted deployment
must provision the same dedicated database login and Edge secret through the
approved secret-management channel before the function is released.

## Physical-device validation matrix

Physical hardware was not available during this phase. Run this matrix before
relying on device-bound attendance outside local browser/API validation.

| Platform | Browser/install mode | Device registration | Attendance ceremony | Lifecycle and recovery |
| --- | --- | --- | --- | --- |
| Android | Current Chrome, browser tab | Register with screen lock/biometric configured; approve from a separate admin session | Check in and check out; deny location permission, then retry; verify outside-geofence rejection | Reload, close/reopen, and launch installed PWA; verify approved-device persistence, replacement pending state, and revoked-device block |
| Android | Chrome installed PWA | Repeat registration and both attendance actions from standalone display mode | Verify WebAuthn prompt and GPS accuracy/permission behavior | Repeat after app/browser restart and network interruption |
| iOS | Current Safari, browser tab | Register with Face ID/Touch ID or device passcode available | Check in and check out; test denied location permission and outside-geofence rejection | Reload Safari; verify credential availability and revoked-device block |
| iOS | Safari Add to Home Screen PWA | Repeat registration and attendance actions from the installed web app | Verify platform authenticator prompt, location prompt, and return from system UI | Relaunch PWA; verify credential persistence and replacement/revocation behavior |

For every row, record device model, OS/browser versions, whether a platform
authenticator was offered, registration result, check-in/out result, location
permission/result, and any console or Edge error without recording credential
material. The local automated WebAuthn fixture suite and desktop UI review do
not substitute for these physical-device ceremonies.
