# Phase 4K.13A — Employee Admin Executor Integration

## Current status

`supabase/tests/employee_administration.test.sql` has 22 pgTAP assertions and no longer attempts `SET SESSION AUTHORIZATION`. Its ordinary-session negative assertion calls the scoped SECURITY DEFINER API as the test runner; the API must reject that call because `session_user` is not `employee_admin_executor`.

The genuine login test is `reporting-worker/tests/test_employee_admin_executor_integration.py`. It is opt-in and is skipped unless both local DSNs and an explicit disposable-project acknowledgement are supplied. Phase 4K.13B ran it against a newly created local project with a process-generated SCRAM credential; the secret and DSNs were not printed or persisted in tracked files. The disposable project's data volume was removed after the result was captured.

## Phase 4K.13B runtime verification

- Docker Desktop's `desktop-linux` engine was healthy (server 28.4.0). The ordinary sandbox could not open its named pipe; elevated read-only Docker access restored diagnostics. The original project and the existing isolated SQL project had distinct project labels, DB ports, containers, and named volumes.
- SQL suite target: the existing `office-attendance-sql-isolated` project at `127.0.0.1:56322`, volume `supabase_db_office-attendance-sql-isolated`. All 30 migrations matched local history through `20261209110000`. The baseline and post-suite checks both found zero profiles and zero Auth users.
- The first SQL run found that the isolated project's copied `employee_administration.test.sql` was stale: it still attempted `SET SESSION AUTHORIZATION` and planned 26 assertions. Only that copied test file was synchronized to the reviewed 22-assertion repository version; migrations and database data were not changed. The subsequent complete run passed all 11 files and 217 assertions.
- The real-login test target was a new project, `phase4k13b-employee-admin-it`, at `127.0.0.1:57422`, with its own database volume and zero initial profiles/Auth users. The test connected with `session_user = employee_admin_executor`, verified its non-superuser flags, no effective privileges on non-extension application relations or sequences, EXECUTE on the scoped API, and no EXECUTE for `service_role`, `authenticated`, or `anon`. Invalid invitation acceptance was rejected; valid acceptance produced an active employee profile, accepted invitation, and matching audit event.
- The executor inherits `SELECT` on five extension-owned read-only relations (`pg_stat_statements` and PostGIS catalog views). It had no effective privileges on non-extension application relations and no sequence privileges. The integration assertion intentionally excludes extension-owned objects and still checks application relations effectively, so a PUBLIC grant on an application relation would fail the check.
- The disposable integration project and its volume were removed after testing. Both existing database containers remained healthy and running. The production `session_user` guard and migration grants were unchanged.
- Regression checks: `npm test` passed 48/48; reporting-worker unit tests passed 39 with the opt-in integration test skipped in discovery (the integration test separately passed); `npm run build` passed; `git diff --check` passed with existing LF-to-CRLF warnings.

## Safe execution procedure

1. From the repository root, make a separate project directory and copy only the Supabase project configuration, migrations, and SQL tests into it:

   ```powershell
   $itRoot = Join-Path $env:TEMP 'phase4k13a-employee-admin-it'
   New-Item -ItemType Directory -Path $itRoot -Force | Out-Null
   Copy-Item .\supabase -Destination $itRoot -Recurse
   ```

   Edit only `$itRoot\supabase\config.jsonc`: choose a unique `project_id`, database port, API port, Studio port, and all other enabled service ports. Check that none of those ports or the project identity match either existing stack. Keep this project disposable and separate from the application checkout.
2. Start and operate only this new project. Apply the migrations and check their history before running tests:

   ```powershell
   supabase --workdir $itRoot start
   supabase --workdir $itRoot migration up --local
   supabase --workdir $itRoot migration list --local
   supabase --workdir $itRoot test db
   ```

   Do not run `db reset` against either existing project. Before tests, use a read-only SQL query in this new database to confirm that `public.profiles` has no unexpected application rows.
3. In the new local project, connect to its database as `postgres` using `psql` and the unique database port, then provision a fresh password for `employee_admin_executor` interactively with `\password employee_admin_executor`. The password prompt does not echo the password. Do not put it in SQL, shell history, source, command arguments, or logs. Keep it in a local secret store or a permission-restricted libpq password file.
4. Supply `EMPLOYEE_ADMIN_TEST_ADMIN_DSN` and `EMPLOYEE_ADMIN_TEST_EXECUTOR_DSN` only in the test process environment/secret mechanism. Both must use the same loopback host, database `postgres`, and explicit port; the login names must be `postgres` and `employee_admin_executor` respectively. Set `EMPLOYEE_ADMIN_TEST_DISPOSABLE_PROJECT=yes` only for this newly created project. Do not print the environment or DSNs.
5. Run the executor integration test from `reporting-worker` with its existing virtual environment:

   ```powershell
   .\.venv\Scripts\python.exe -m unittest tests.test_employee_admin_executor_integration -v
   ```

   The test first checks the real `session_user`, non-superuser status, absence of direct profile-table and public-sequence privileges, and scoped API EXECUTE. It then verifies rejection of a mismatched invitation and successful acceptance, the active employee profile, accepted invitation state, and the matching audit event.
6. This successful flow intentionally writes an immutable audit row that references its synthetic profiles and invitation. The audit trigger and foreign keys prevent safe row-level cleanup. Therefore, use this test **only** in the newly created disposable project and remove that new project/its resources after capturing the results. Do not remove, reset, or stop either existing stack. This is why the integration test requires an explicit disposable-project acknowledgement.

The test contains no fallback identity impersonation and does not grant additional privileges. A normal `unittest discover` run reports it skipped as **NOT RUN** unless the isolated credentials and opt-in acknowledgement are present.
