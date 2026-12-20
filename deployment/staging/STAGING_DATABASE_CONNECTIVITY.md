# Staging database connectivity review

## Findings

### Managed Edge Functions (`employee-admin`, `device-security`)

Both functions open raw PostgreSQL TCP connections with Deno's `@db/postgres` 0.19.5 `Pool`. `employee-admin` constructs a pool of at most **3 connections per warm function isolate** and permits a **4 second pool-acquisition wait**. Its configured server startup options set `statement_timeout=8000` and `lock_timeout=3000`; no separate driver connect timeout is set. `device-security` uses a pool of at most **4 per isolate**, bounds `pool.connect()` with a **4 second application timeout**, and applies the same server-side statement/lock limits. Pool creation is at module scope. The caps multiply with the number of warm isolates; they are not project-wide caps.

Both functions require a direct database URL at `db.<same-project-ref>.supabase.co:5432`, database `postgres`, and rebuild its username/password from the dedicated executor env vars. They discard URL query parameters and force `sslmode=verify-full` for hosted DB connections. `employee_admin_executor` is verified inside `employee_admin_profile_api` using `session_user`; `attendance_executor` is checked in JS (`select session_user`) and again by the SQL functions. Their migrations give no direct table/sequence access and narrowly grant their respective API RPCs.

Supabase's current connection guidance says direct endpoints are IPv6 by default (IPv4 only with the IPv4 add-on) and recommends shared pooler transaction mode for serverless/Edge because of short-lived connections. Its Edge Function runtime supports Deno TCP clients, so direct TCP is technically supported in principle; however, actual reachability depends on project/network settings. Database Network Restrictions block direct Edge Function access. The project has not been created, so Edge egress/IPv6, network restrictions, project plan/add-on, and direct route have not been verified.

**Code/design compatibility gap:** the current URL validators reject pooler hostnames, port 6543 and pooler username format. Therefore the recommended Edge transaction-pooler path cannot be configured without a reviewed code change. Direct access can be considered only after a staging smoke test proves IPv6 reachability, full TLS validation and an acceptable aggregate connection budget, and after deciding not to enable incompatible DB network restrictions. Do not change the `session_user` identity checks, executor grants, or use `service_role` as a workaround. The safe alternative is a reviewed architecture/code change that supports the chosen pooler/API while preserving each executor identity and least privilege.

### Reporting worker on Ubuntu VM

`reporting-worker` uses Psycopg 3 (`psycopg[binary]`). It creates one persistent connection per worker process with `autocommit=True`, explicit `sslmode=verify-full` for hosted endpoints, optional `sslrootcert`, and `connect_timeout=5`. `Database.connect` verifies `session_user='report_worker'` and closes/rejects any unexpected login. It has no internal connection pool. The worker validates that its configured database URL username decodes to `report_worker`; migrations/grants restrict this role to reporting RPCs. It must never use a privileged login or service-role key.

For a persistent Ubuntu backend, Supabase recommends the direct endpoint where the host supports IPv6 or the project has the IPv4 add-on. If the VM is IPv4-only without the add-on, use the exact shared **session-mode** pooler endpoint/user copied from that staging project's Dashboard Connect panel; the worker's hostname is not hardcoded, but DB credentials must still be the restricted role. Do not invent the pooler hostname or role syntax. VM OS/network and plan are UNKNOWN until discovery.

### Hosted CLI migrations

Supabase recommends direct DB connections for migrations/native sessions. CLI migration target is separate from the Edge Function application pools. Direct DB endpoint IPv6/network reachability and protected DB password prompt must be verified by the operator before the later staging migration window. The hosted CLI uses explicit project ref for target selection, then connects to project DB; do not use a database URL or pooler as a ref substitute.

## TLS and secret handling

- Edge Functions force `sslmode=verify-full` and reconstruct the URL with the dedicated role/password. Exact certificate trust behavior of `@db/postgres` in the deployed Edge Runtime has not been smoke-tested here. Confirm TLS chain and hostname verification against the staging endpoint; never downgrade to `require`/`disable` for hosted connections.
- Worker Psycopg uses `verify-full`; an approved CA file may be set with `REPORT_DATABASE_SSLROOTCERT`. Default system trust is used otherwise.
- Executor roles are created by migrations without password literals. Set each unique password through an approved password manager/operator channel (PostgreSQL's interactive `\password role` avoids putting it in SQL text, command line or history). Store matching Edge secrets in the staging Edge Function secret store. For reporting, prefer a root-only file/systemd `LoadCredential` for the complete staging-only DSN; do not put it in tracked files, `worker.conf`, command arguments, journals or support tickets.
- CLI secret setting can read a protected untracked env file with `secrets set --env-file`; see `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md`. Values do not go in command args. The dashboard secret form is an alternative.

## Staging connectivity acceptance before deployment review closes

1. Confirm selected plan and copy the exact direct and pooler URIs from staging Dashboard Connect (do not share credential-bearing strings).
2. Determine whether the chosen Edge Function network can resolve/reach direct IPv6 endpoint on TCP 5432 with verify-full. Check whether Database Network Restrictions are enabled; with the current architecture, enabling them breaks direct Edge DB access.
3. Run controlled connection smoke tests from a staging function/runtime and worker host with no query/data mutations: connect, verify TLS and `session_user`, then disconnect. Never print DSN or password. Confirm identity equals the expected executor and `report_worker` respectively.
4. Measure warm-isolate count/pool consumption under representative staging load; current 3/4 per-isolate pools can multiply. Choose a safe concurrency/connection budget.
5. Determine and document connect-timeout behavior. Edge pool acquisition is bounded at four seconds, but that does not prove TCP connection cancellation. The reporting worker now passes Psycopg `connect_timeout=5`; confirm failure/recovery behavior on the selected staging host.
6. If direct Edge connectivity fails or network restrictions are required, do not proceed. Review a code/architecture change that supports pooler or HTTPS RPC while retaining isolated DB authorities and all SQL guards.

## Disposable integration results and current decision

On a new disposable local Supabase project with an isolated project ID and ports:

- The full SQL suite passed: 11 files, 217 assertions, including attendance executor and reporting security tests.
- The device-security Edge integration passed 55 assertions after allowing the local Docker-only `db` host when the Supabase API origin is local. This exercised real local Auth JWTs, Deno PostgreSQL connections, WebAuthn registration/challenge/attendance paths, concurrency, and the `attendance_executor` checks. The local PostgreSQL server had SSL disabled; this is **not** TLS certificate evidence.
- The employee-admin function returned its authenticated directory response through the real local Edge runtime and restricted scoped profile API. That API itself verifies `session_user='employee_admin_executor'`; the successful response exercises that check.
- The reporting worker authenticated as `report_worker`; `Database.connect` now checks `session_user` at startup and sets a five-second libpq connection timeout. Manual `--dry-run` completed without SMTP configuration. After fixing the date-sensitive fixture, its fake-SMTP E2E passed with 18 synthetic deliveries, ineligible-recipient suppression, report/CSV privacy checks, and no live email.

The transaction pooler integration test was not completed because the disposable local Supavisor service did not start. Current validators reject pooler hosts, port 6543, and shared-pooler role syntax. The public `@db/postgres` 0.19.5 API documentation does not expose a prepared-statement disable switch. Since Supabase documents that shared transaction mode does not support prepared statements, that path needs protocol-level and real pooler testing before selection.

**Decision: HOLD.** Local integration now proves both Edge Functions can reach a local Postgres instance and preserve their executor identity. Managed Edge Functions support Deno TCP, but the actual staging route, IPv6 availability, TLS hostname validation, network restrictions, and connection budget remain unknown because no hosted staging project/ref exists. Supabase recommends the shared transaction pooler for Edge workloads; current code does not support its endpoint format and compatibility is unproven. If direct staging access is unavailable or network restrictions are required, use a separately secured persistent HTTPS backend as the fallback candidate, with Supabase JWT validation and separate restricted DB logins for each operation family; do not switch to a service-role database connection.

Required before deployment approval: (1) hosted staging direct connection from each function with TLS hostname validation and actual `session_user`; (2) confirm direct endpoint IPv6/IPv4 route and project network restrictions; (3) measure aggregate connections and approve capacity; (4) reporting worker hosted TLS, role, timeout and dry-run; and (5) decide whether transaction pooling or an HTTPS backend is needed if direct fails. Current direct pool demand is `3 × employee-admin warm isolates + 4 × device-security warm isolates + reporting worker processes`; this is not a project-wide cap.

Official references: [Supabase PostgreSQL connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres), [Edge Function PostgreSQL clients](https://supabase.com/docs/guides/functions/connect-to-postgres), [Supabase database network restrictions](https://supabase.com/docs/guides/platform/network-restrictions), and [Deno `@db/postgres` 0.19.5 API](https://jsr.io/@db/postgres/doc).
