# Phase 4C — Scheduled Attendance Reporting
## Architecture and Security Design Review

**Review type:** Read-only architecture and security assessment  
**Project:** Office Attendance PWA  
**Reporting timezone:** `Asia/Kolkata`  
**Scope:** Local repository inspection and design only. No production VM, Supabase project, database, SMTP server, or email was accessed.

## 1. Executive summary

The local application already has a sound browser-side reporting foundation: reports use explicit Asia/Kolkata boundaries, page through the complete selected range, and employee reports add an `employee_id` filter while relying on RLS. These controls are helpful for the UI, but they do not form an authorization boundary for a backend worker. The existing `profiles` and attendance policies also do not enforce exactly one administrator.

Recommended design: one isolated, short-running Python worker on the existing Ubuntu VM, activated by two systemd calendar timers in UTC. The worker should compute IST report periods, retrieve only report fields from Supabase through a dedicated least-privilege database/API boundary, produce in-memory HTML and CSV, and send one individually addressed message per eligible recipient through the supplied Google Workspace SMTP account. Persist a private per-recipient delivery ledger, claim work atomically, enforce explicit employee scoping in the data query, and recover missed schedule windows by scanning for undelivered periods. Do not put the worker behind Caddy or expose an HTTP trigger.

Use this approach only after confirming Google Workspace permits the automation and the VM can reach Supabase and Gmail reliably. The successful SMTP test and credentials described in the request are user-supplied facts; they were not independently verified in this review. Google documents account sending limits and says app passwords can be revoked, including automatically after a Google Account password change, so the account and recovery plan require ongoing ownership. [Google Gmail sending limits](https://support.google.com/mail/answer/22839), [Google app passwords](https://support.google.com/accounts/answer/185833)

## 2. Current architecture findings

### Verified local project facts

- Frontend: React + Vite PWA. `src/supabase.js` reads only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. The root `.env` was not read or printed; only variable names were inspected.
- Database: SQL migrations in `supabase/migrations/001_initial.sql`, `002_geofence_reload_and_gps_fix.sql`, and `003_attendance_reporting_index.sql` define the current local schema. No `supabase/config.toml`, Edge Function directory, schedule, or mail integration was found.
- Identity: `profiles.id` references `auth.users(id)`; `email` is required and unique; `role` is `admin` or `employee`; `is_active` defaults to true. The application loads the signed-in profile by `id`, and the admin dashboard loads profiles for its roster.
- Attendance: `attendance_sessions.employee_id` references `profiles.id`; timestamps are `timestamptz`; an open session has null `punch_out_at`. Coordinates are stored in this table but must not be selected for email reports.
- Authorization: RLS allows users to read their own sessions and an active admin to read all. Client attendance writes are blocked and go through `record_attendance()`. This is appropriate for the UI. A privileged reporting worker would bypass these protections unless it uses a separate restricted identity and an explicit query contract.
- Administrator count: the schema has no constraint or provisioning function that guarantees one administrator. `role` is a per-profile enum column and can be set by the admin-manage-profiles policy. The one-admin rule is currently a documented convention, not a database invariant.
- Inactive profiles: `is_active = false` prevents active-role checks and attendance RPC writes, but does not delete the profile or its attendance. The admin UI includes inactive profiles. No email-delivery approval state exists.
- UI reporting: `src/attendanceReports.js` has `REPORTING_TIME_ZONE = 'Asia/Kolkata'`, an explicit `+05:30` month-range helper, deterministic ordering by `punch_in_at` and `id`, and keyset pagination with a configurable page size (default 500). It selects `id, employee_id, punch_in_at, punch_out_at`; employee access requires `employeeId` and adds an equality filter. `fetchAttendanceMonth()` covers a calendar month. `src/main.jsx` also has bounded recent-activity queries capped to 60 employee / 500 admin rows; those are dashboard snapshots, not report queries.
- Worktree: at review time, there were pre-existing changes to `.gitignore`, `README.md`, `package.json`, `src/main.jsx`, and `src/style.css`, plus untracked `src/attendanceReports.js`, `supabase/migrations/003_attendance_reporting_index.sql`, and `tests/`. Those were not changed. The only intended change for this task is this review document.
- Email and VM facts: Gmail Workspace account, successful local SMTP test, and Ubuntu/Caddy/service/domain details are supplied in the request, not independently verified. No VM or production connection was attempted.

### Assumptions to verify before implementation

- `profiles.email` is the authoritative current delivery address, including for the admin. The code does not establish synchronization with `auth.users.email`.
- The systemd manager uses UTC or the timer expressions include explicit `UTC`. The design below uses explicit UTC to avoid host timezone dependence.
- The attendance report period is assigned by **punch-in timestamp** (as the existing monthly report documents). A session punched in before the period and punched out during it is therefore not included. Confirm that this attribution is intended.
- The reporting worker can run as a dedicated unprivileged OS account and is permitted outbound TLS connections to Supabase and Google SMTP.

## 3. Recommended architecture

Run one isolated Python worker and no listener/service port. Two systemd timers invoke the same one-shot systemd service. The worker supports a `run-due` mode that determines the expected report periods and reconciles any missing deliveries from its durable delivery ledger. Report generation and mail sending remain separate steps so a failed SMTP transaction does not require recalculating the period.

For Supabase access, prefer a dedicated database login (or equivalent restricted server identity) that can read only approved report views/RPCs and update only the private delivery ledger. Do not use a broad `service_role` key as the default: it bypasses RLS and would give a compromised worker broad project access. If platform constraints force use of the Supabase API with a service-role/secret key, isolate it server-side, minimize its lifetime and network exposure, and enforce role, recipient, and row filters in a small audited query module. Supabase documents that secret/service-role keys bypass RLS and must remain server-side. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)

Direct database access brings its own credential and network security requirements. Use TLS certificate verification, a dedicated read-only login for report data, and narrowly granted write access to the delivery ledger. Prefer database functions/views that expose only needed columns. Do not grant the worker general access to profiles, auth schemas, geofence data, or punch coordinates. If creating such a database role or access layer is operationally impractical, use a server-side Edge Function with narrowly implemented operations rather than placing a full service-role key in a persistent VM process.

### Architecture diagram

```mermaid
flowchart LR
  T1[systemd weekly timer<br/>Mon 04:00 UTC] --> S[One-shot isolated reporting service]
  T2[systemd monthly timer<br/>1st 04:00 UTC] --> S
  S --> P[IST period calculation<br/>and missed-period reconciliation]
  P --> L[(Private delivery ledger<br/>claim / status / audit)]
  P --> D[Restricted Supabase query boundary]
  D --> A[(profiles + attendance_sessions<br/>selected report fields only)]
  D --> EP[Employee-scoped payload<br/>employee_id = recipient ID]
  D --> AP[Admin team payload<br/>all team IDs, period-bounded]
  EP --> R[HTML + CSV rendered in memory]
  AP --> R
  R --> M[Google Workspace SMTP<br/>STARTTLS port 587]
  M --> L
  L --> O[systemd journal<br/>metadata only]
```

### Component-by-component data flow

1. Each timer triggers `office-attendance-report.service` at its UTC schedule. No public HTTP endpoint or Caddy route is involved.
2. The worker acquires a process lock, verifies database connectivity and validates the expected report run. It calculates date boundaries using `Asia/Kolkata`, independently of the VM timezone.
3. It looks up the period’s expected eligible recipients. Active employees are eligible. Inactive employees are eligible only if a non-revoked approval is bound to the exact current profile email. The admin recipient is selected independently and must pass the configured admin invariant.
4. The worker atomically creates/claims one ledger row per recipient and report period. Existing sent or currently leased rows are not sent again.
5. It fetches each employee’s rows with a database-side employee ID filter. It fetches the admin team rows separately. Each query is range-bounded and paginated without a 60/500 application cap.
6. HTML and CSV are generated in memory, with no GPS columns. Each employee gets one message addressed only to that employee. Admin gets a separate team report. Never CC/BCC employees together or reuse an admin payload for employee messages.
7. The worker sends via SMTP with STARTTLS and certificate validation, then records acceptance metadata and final state. Logs contain period, recipient profile ID or masked address, counts, delivery ID, and sanitized failure code only.

## 4. Security and authorization model

### Supabase credentials and report authorization

- Never place Supabase secret/service-role credentials in Vite variables, the frontend bundle, `.env.example` intended for frontend builds, or source control.
- Preferred: create a dedicated DB login that can select only a safe report view/RPC and modify only the delivery ledger. Use database grants as the primary privilege boundary. A DB-side function may validate `employee_id` against a recipient policy record and return rows for that one identity; keep its `search_path` fixed and avoid general-purpose dynamic SQL.
- If using Supabase API/service-role credentials, treat the process as fully trusted with RLS bypass. Keep the key in a root-owned secret file or secret manager, limit account/OS access, never log it, and put explicit role and employee scoping checks in the server query layer. Service-role credentials do not substitute for authorization logic.
- Employee query must include both date bounds and `employee_id = recipient_profile_id` in the database query itself. Do not fetch the whole team and filter in Python or HTML generation.
- Admin team query is executed only for the selected active admin delivery record and only to the admin address. Require exactly one eligible admin profile at startup; fail closed and alert if zero or multiple candidates exist. Also consider a protected configuration table for the designated admin profile ID to remove ambiguity.
- Require a single-instance lock locally and atomic database claims for cross-process/multi-host safety. Manual `systemctl start` should only cause an idempotent due-period reconciliation; it must not accept caller-supplied recipients or arbitrary date ranges.

### Administrator invariant

No unique partial index or other invariant in the inspected schema enforces one admin. A unique index on the enum `role` is not directly available as written; enforce count through a protected provisioning workflow/trigger or store the designated admin in a private singleton config table with a foreign key to a profile and validate the profile's role. Even after database enforcement, the worker should fail closed unless exactly one active admin recipient is resolved.

### Data minimization

Select only the columns needed for reports. Do not fetch or render any `*_lat`, `*_lng`, or `*_accuracy_m` fields. Avoid `SELECT *`. CSV should include punch-in, punch-out (blank if open), and status; the admin CSV may add employee name. Do not introduce late, absence, percentage, working-hour, shift, break, or productivity calculations.

## 5. Inactive employee approval design

Use a separate private approval table rather than a loosely governed boolean on `profiles`. Suggested policy:

- One current approval per employee, default absent = denied.
- Store the exact normalized email approved, approver profile ID, approval timestamp, and optional revocation timestamp/actor. Record changes in an audit-friendly way.
- Delivery is allowed for an inactive employee only if the approval is current, not revoked, and `lower(trim(approved_email)) = lower(trim(profiles.email))` at send time.
- If the profile email changes, the exact-address comparison fails closed until approval is reissued for the new address. Old queued deliveries must re-resolve the current profile and approval immediately before sending; do not trust a recipient snapshot alone.
- Revocation suppresses all pending/claimed-but-not-sent deliveries. A send already accepted by SMTP cannot be recalled; record this boundary.
- Restrict updates to a protected admin-only RPC or controlled backend workflow; do not let employees grant themselves approval. Since current admin policies allow broad profile management and multiple admins are possible, make the new approval path explicitly check the designated admin invariant.

Possible schema direction (proposal only; do not execute):

```sql
create table private.employee_report_email_approvals (
  employee_id uuid primary key references public.profiles(id) on delete restrict,
  approved_email text not null,
  approved_by uuid not null references public.profiles(id),
  approved_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id),
  constraint approval_email_nonempty check (length(trim(approved_email)) > 3)
);
-- No client grants. Mutations through an admin-checked function only.
```

If audit retention must preserve multiple approval/revocation cycles, use an append-only approval history plus a current-state view instead of overwriting this row. Exact current-email matching remains mandatory.

## 6. SMTP configuration and credential handling

The request supplies a successful Gmail SMTP authentication test using `smtp.gmail.com:587` with STARTTLS, and identifies a Google Workspace sender. This review did not test it. A laptop success does not demonstrate VM egress, DNS, CA trust, clock correctness, Workspace policy, or sender acceptance on the production VM.

Before rollout, confirm with the Workspace administrator that automated attendance reports are permitted for this account and acceptable under company policy. Google’s consumer Gmail documentation describes daily and recipient-count sending limits; Workspace-specific quotas and enforcement depend on the account/service and must be confirmed in the organization’s current admin documentation. Keep recipient count far below the applicable limit and send one recipient per message. [Google Gmail sending limits](https://support.google.com/mail/answer/22839)

Google app passwords require 2-Step Verification, may be unavailable under some organization/account policies, and are revoked after a Google Account password change. Plan rotation and recovery with the Workspace administrator; Google recommends revoking app passwords that are no longer used. [Google app password guidance](https://support.google.com/accounts/answer/185833)

### Example variable names only

```text
SUPABASE_DB_HOST
SUPABASE_DB_NAME
SUPABASE_DB_USER
SUPABASE_DB_PASSWORD
SUPABASE_DB_SSLMODE
SMTP_HOST
SMTP_PORT
SMTP_USERNAME
SMTP_APP_PASSWORD
SMTP_FROM_ADDRESS
REPORT_TIMEZONE
REPORT_LOG_LEVEL
REPORT_MAX_ATTEMPTS
```

Do not populate sample values in this document. Prefer systemd `LoadCredential=` or a supported secret manager. If using an environment file, place it outside the repository (for example `/etc/office-attendance-report/worker.env`), owned by root and readable only by root or a narrowly scoped service group (`0600` or equivalent). The service user must not be able to change credentials. Do not pass secrets on the command line, commit them, copy them to temporary report folders, or include exception details that may contain credentials in logs. Rotate by creating a replacement credential, updating the secret store/file, restarting the worker service, validating a safe connection in non-production, then revoking the old credential. Coordinate revocation with the Workspace admin.

Use TLS certificate validation for SMTP. For Python, require STARTTLS, call `EHLO`, `STARTTLS` with a trusted SSL context, then authenticate. Do not silently fall back to plaintext. SMTP credentials should be dedicated to this function, not a personal user mailbox if Workspace provides a better managed sender identity.

## 7. Database delivery-log schema proposal

Keep the ledger in a non-exposed `private` schema (or otherwise revoke all access from `anon` and `authenticated`). The worker’s restricted DB identity should have only the needed `SELECT`/`INSERT`/`UPDATE` permissions. Avoid storing message body, CSV contents, SMTP credentials, or sensitive personal details in this table.

```sql
create table private.report_deliveries (
  id uuid primary key default gen_random_uuid(),
  report_type text not null check (report_type in ('weekly', 'monthly')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  recipient_profile_id uuid not null references public.profiles(id) on delete restrict,
  recipient_email_snapshot text not null,
  delivery_status text not null default 'pending'
    check (delivery_status in ('pending', 'processing', 'sent', 'retryable_failed', 'permanent_failed', 'suppressed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  idempotency_key text not null unique,
  lease_owner text,
  lease_expires_at timestamptz,
  provider_message_id text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint valid_report_period check (period_start < period_end),
  constraint unique_recipient_period unique
    (report_type, period_start, period_end, recipient_profile_id)
);
create index report_deliveries_retry_idx
  on private.report_deliveries (delivery_status, lease_expires_at, updated_at);
```

Use `report_type + period_start + period_end + recipient_profile_id` as the semantic uniqueness key. `idempotency_key` can be a deterministic hash of the same canonical values and must not include email address; changing an email does not create a duplicate report period. Before send, re-resolve current recipient and policy, and update the email snapshot only when a retry is still allowed. Consider a dedicated immutable attempt table if support needs per-attempt audit detail.

### Idempotency, concurrency, and retry semantics

- Claim a pending/expired row in a short DB transaction (`SELECT ... FOR UPDATE SKIP LOCKED` or compare-and-set update) and set `processing`, lease owner and expiry. Do not hold a DB transaction open while connecting to SMTP.
- Retry transient DNS/network/timeouts and SMTP 4xx with bounded exponential backoff and jitter, e.g. 1, 5, 15, then 60 minutes, with a small configured maximum attempt count. After exhaustion, mark retryable failure and alert for controlled manual retry.
- Treat authentication/authorization errors and malformed recipient addresses as permanent until configuration changes. SMTP 5xx recipient rejection is usually permanent for that address; classify by response code and preserve only a sanitized code/reason.
- Recover expired `processing` leases to pending/retryable after verifying the previous attempt state. Prevent two active workers through both a local OS lock and DB lease/claim.
- Manual retry should be an audited operator action that resets only eligible failed rows; a full re-run of the worker must remain idempotent.
- SMTP does not provide transactional exactly-once semantics with the database. If the SMTP server accepts a message and the worker crashes before persisting `sent`, retry can create a duplicate. Conversely, mark-sent-before-send can lose mail. Use at-least-once delivery with a unique ledger, stable `Message-ID` derived from delivery ID, bounded retries, and a reconciliation process. This reduces duplicate and missing reports but cannot prove exactly once through SMTP.

## 8. Scheduling design (IST and UTC)

`Asia/Kolkata` is UTC+05:30 year-round. Both requested 09:30 IST schedules map to **04:00 UTC**.

| Report | IST schedule | UTC schedule | Period |
|---|---|---|---|
| Weekly | Every Monday, 09:30 IST | Every Monday, 04:00 UTC | Previous Monday 00:00 IST inclusive to this Monday 00:00 IST exclusive |
| Monthly | First calendar day, 09:30 IST | First calendar day, 04:00 UTC | Previous month’s first day 00:00 IST inclusive to current month’s first day 00:00 IST exclusive |

Suggested timer expressions (illustrative; do not install here):

```ini
# office-attendance-report-weekly.timer
[Timer]
OnCalendar=Mon *-*-* 04:00:00 UTC
Persistent=true
AccuracySec=1s
Unit=office-attendance-report.service

# office-attendance-report-monthly.timer
[Timer]
OnCalendar=*-*-01 04:00:00 UTC
Persistent=true
AccuracySec=1s
Unit=office-attendance-report.service
```

Both timers may activate the same service; systemd will not start a second instance of the same active service unit, and the worker’s database claim remains the cross-process safety mechanism. `Persistent=true` causes a missed calendar event to trigger when the timer becomes active again, but it is not a complete business-period backfill system. The worker must enumerate every expected weekly/monthly period absent from the ledger and apply an explicit catch-up policy, while preventing duplicate periods. [systemd.timer documentation](https://freedesktop.org/software/systemd/man/latest/systemd.timer.html)

### Period calculations and calendar edges

- Compute dates in `ZoneInfo("Asia/Kolkata")`, then convert each local midnight to UTC instants for querying. Never use naive timestamps or assume the VM's timezone.
- Weekly period is derived from the scheduled local Monday date: start is seven calendar days earlier at local midnight; end is the scheduled Monday at local midnight. Monday–Sunday are included by the half-open interval.
- Monthly period is derived from the scheduled local first-of-month date: start is first of the previous month; end is first of the current month. Use calendar arithmetic, not a fixed 30-day subtraction. This handles 28/29-day February, 30/31-day months, and year boundaries.
- Since the reports use punch-in time attribution, a session spanning the period boundary belongs to the period containing its punch-in. Open sessions are included if their punch-in is in range, with blank punch-out and `Currently open`/`Open` status at generation time.
- Missed periods: reconcile from a persisted last-success/expected-period cursor or derive all due periods from a defined rollout start. On boot, process old periods in order with a configurable lookback/catch-up limit and alert if beyond it. Do not silently send an unlimited historical backlog.
- Long run: ensure only one run is active; use renewable leases and a total runtime limit. If a run exceeds the limit, release or expire claims safely and resume undelivered recipient records on the next invocation. The next period should not be suppressed because the prior period is still processing.

## 9. Failure handling and recovery

- **Database/Supabase unavailable:** fail the run before claiming recipients if possible; exit nonzero for systemd observability. Use bounded retries in-process, then rely on the next timer/manual operator run plus catch-up scan.
- **Authorization/query failure:** stop all sends for that run and alert. Do not fall back to a broader credential or unfiltered query.
- **SMTP timeout after DATA:** delivery may be ambiguous. Keep `processing` until lease expiry, then retry with same deterministic Message-ID and ledger key; document possible duplicate.
- **SMTP authentication failure:** stop retry storm, mark configuration failure, alert. Retry only after credential or policy correction.
- **Temporary rejection:** classify 4xx as retryable; apply backoff. **Permanent recipient rejection:** mark permanent, alert an administrator to verify the address; do not retry indefinitely.
- **Worker crash/restart:** systemd may restart failures, but the worker should be a one-shot process. Use `Restart=on-failure` with a short `RestartSec`; rely on delivery claims/leases to resume work. Avoid `Restart=always` loops on configuration failures.
- **Missed timer/VM downtime:** `Persistent=true` triggers after timer reactivation; the worker’s period reconciliation determines which reports are missing. `Persistent=true` alone does not guarantee all intermediate periods are individually replayed.
- **Report takes longer than expected:** process recipients in bounded batches, renew leases, and allow per-recipient progress. Do not keep all reports in a long-lived DB transaction or hold rendered CSVs on disk.
- **Observability:** systemd journal with structured metadata, nonzero exit status on run-level failures, and an alert channel for exhausted retries, multiple/no admin, missed backlog, and auth failures. Configure journal retention/size limits or a dedicated logrotate-managed file. Never log report contents, complete attendance rows, SMTP conversation data, credentials, or raw unsanitized provider errors.

## 10. VM resource and isolation assessment

For this team size and low frequency, a small one-shot Python process on the existing VM is operationally reasonable **if** resource headroom, outbound connectivity, and security ownership are confirmed. It should not change Caddy, Nginx, the existing `office-attendance.service`, or any unrelated services. It needs no port and should not bind a socket. A separate VM/managed worker or Supabase Edge Function is safer for isolation and avoids coupling email delivery to the web host, but adds infrastructure/operations. If the VM has very limited disk or is considered a high-value public-facing host, use the isolated alternative.

Suggested OS boundaries:

- Dedicated service user with no login shell, no home write access beyond a small state directory, and no access to app deployment directories.
- Code under `/opt/office-attendance-report/` read-only to service user; a dedicated virtual environment. Install only a PostgreSQL driver and standard-library email/time/date modules. If using Supabase HTTP, use a minimal HTTP client or standard library and avoid additional framework dependencies.
- Secrets outside repository under `/etc/office-attendance-report/`; state/lock under `/var/lib/office-attendance-report/` with restrictive ownership. Prefer in-memory report generation; if files are unavoidable, use a private `0700` temporary directory, `0600` files, secure random names, and guaranteed cleanup in `finally` plus boot-time stale-file cleanup.
- systemd sandboxing as compatible with network needs: `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=strict`, `ProtectHome=true`, `ProtectKernelTunables=true`, `ProtectControlGroups=true`, `RestrictSUIDSGID=true`, `LockPersonality=true`, `UMask=0077`, and narrowly writable `ReadWritePaths=` for state only. Network egress must remain available to Supabase and SMTP; do not claim network isolation unless firewall rules are actually configured.
- Keep output in journald or a dedicated log with rotation/retention. Do not store attachments on persistent disk by default.

Example service unit design (illustrative only):

```ini
# office-attendance-report.service
[Unit]
Description=Scheduled attendance report worker
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=attendance-report
Group=attendance-report
WorkingDirectory=/opt/office-attendance-report
ExecStart=/opt/office-attendance-report/.venv/bin/python -m report_worker run-due
EnvironmentFile=/etc/office-attendance-report/worker.env
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=/var/lib/office-attendance-report
Restart=on-failure
RestartSec=60s
```

For stronger secret handling, replace `EnvironmentFile=` secrets with `LoadCredential=` and read the credential file from `$CREDENTIALS_DIRECTORY`. The example shows service isolation but should be validated against Ubuntu 24.04 systemd behavior and required DB/SMTP libraries before deployment. Use `journalctl`/systemd status and a limited journal retention policy; if separate file logs are required, configure logrotate with restrictive permissions. Keep the worker disabled until approved and deployed.

### systemd versus cron

Recommend systemd timers. They provide first-class unit isolation, journal integration, missed-event persistence for calendar timers, service dependency handling, and straightforward status inspection. Cron is simpler but provides weaker per-job isolation and typically requires separate logging, locking, and missed-run logic. The worker still needs durable period reconciliation because timer persistence alone does not solve all catch-up cases. [systemd.timer documentation](https://freedesktop.org/software/systemd/man/latest/systemd.timer.html)

## 11. Report data correctness and reuse assessment

The existing reporting helper is a useful behavioral reference, not a secure server module. It imports no React code, but it expects a Supabase client and uses client roles/RLS. A backend worker can port the pure semantics—IST formatting, half-open ranges, completed/open status, deterministic `punch_in_at` + `id` ordering, and keyset pagination—into a server-owned module. Do not import the frontend helper if that creates a browser bundle dependency or encourages reuse of browser authorization assumptions.

Worker query requirements:

- Filter `punch_in_at >= period_start` and `< period_end` using UTC instants corresponding to IST local midnight.
- For an employee, add `employee_id = exact recipient profile ID` to the database query itself. Pagination must retain this scope on every page.
- For admin, query all attendance rows for the period and join employee names from profiles. Include historical records for active and inactive profiles. Do not restrict team data to active employees.
- Select only `id`, `employee_id`, `punch_in_at`, `punch_out_at`, and display name needed in the admin output. No GPS columns.
- Use keyset pagination ordered deterministically by `(punch_in_at, id)` and the same sort direction and cursor predicate on every page. Do not stop at 60/500 rows; if a query API has a per-response limit, continue until a short page/empty result. For very large ranges, use bounded batches and avoid retaining unbounded datasets in memory if practical.
- Preserve open sessions as actual rows with an empty punch-out and open status; do not infer absence or hours.
- Monthly period attribution by punch-in timestamp means a session crossing a month boundary is included only if the punch-in is in that month. This matches the README description of the existing monthly view. Confirm this as an intended business rule.

The existing migration `003_attendance_reporting_index.sql` adds a range index on `(punch_in_at desc, id desc)`, appropriate for the deterministic date-range scan. The per-employee index `(employee_id, punch_in_at desc)` exists from the initial migration. Validate query plans and index coverage in a non-production environment once access is available; do not add indexes solely from this review.

## 12. Testing strategy

All testing must use mock records, a local/non-production Supabase project, and a mocked SMTP transport or dedicated test mailbox approved for testing. No production emails.

1. Weekly Monday boundary: prior Monday 00:00 IST included; Sunday end-of-day included; scheduled Monday 00:00 IST excluded.
2. Monthly boundary: prior month first midnight included; current month first midnight excluded.
3. Year transition (December/January), leap February, 28/29 days, and months with 30/31 days.
4. Employee query and rendered HTML/CSV contain only the target `employee_id` even when rows for other staff exist in the fixture.
5. Admin report includes all team IDs and historical inactive staff records, but no unrelated profiles/data.
6. Inactive employee with exact-email approval is delivered; without approval is suppressed.
7. Revoked approval suppresses pending work and immediately-before-send recheck blocks a revoked claimed row.
8. Email changed after approval fails closed until a new approval matches the exact current address; verify address normalization behavior.
9. Missing and multiple admin profiles both fail closed with no mail; verify the designated admin invariant.
10. Two concurrent worker starts claim a delivery only once.
11. Restart/crash before send, during SMTP, after SMTP acceptance but before ledger update; confirm lease recovery and document ambiguous duplicate case.
12. SMTP auth failure and DNS/network timeout classification.
13. Temporary SMTP 4xx retry/backoff and permanent 5xx recipient rejection behavior.
14. Database unavailable before claims and after some recipient sends; verify resumable per-recipient state.
15. Supabase/database authorization rejection causes fail-closed behavior and no broadened fallback query.
16. Large attendance dataset exceeds UI caps; validate complete keyset pagination, stable ordering, and no missing/duplicate rows at page boundaries with identical punch-in timestamps.
17. CSV escaping (commas, quotes, newlines), UTF-8 names, blank punch-out, time formatting, and employee/admin dataset isolation.
18. VM downtime: test `Persistent=true` behavior in a disposable environment and worker ledger catch-up for multiple missed periods.
19. Assert no latitude, longitude, accuracy, late/absence/percentage/hour/shift/break/productivity field appears in query projection, HTML, CSV, or logs.
20. Verify cleanup and restrictive permissions for temporary files, if any; verify log retention and sanitized exception output.

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Privileged key compromise gives broad data access | Dedicated least-privilege DB identity and private report interface; if service role is unavoidable, isolate and tightly control it; never frontend. |
| Employee receives team report | Separate query path and per-recipient payload; employee ID filter in SQL/API query; test CSV and HTML data sets; send one recipient per message. |
| Inactive employee mail to unapproved or outdated address | Default-deny approval record bound to exact current email; recheck at send time; revoke pending rows. |
| Admin ambiguity or accidental team disclosure | Enforce designated admin invariant; worker fails on zero/multiple eligible admins; admin-only payload generation path. |
| Duplicate or missing mail on crash | Unique delivery key, atomic claim/lease, deterministic Message-ID, retries and reconciliation; acknowledge SMTP cannot guarantee exactly once. |
| Workspace policy, app password revocation, quota, suspension | Written Workspace approval, owner, monitoring, rotation/revocation procedure, low volume, alert on auth failure. |
| VM downtime delays report | `Persistent=true` plus durable period catch-up; monitor last successful period; provide controlled operator retry. |
| CSV or logs disclose attendance/GPS | No GPS projection; in-memory rendering; metadata-only logs; tight temporary permissions and cleanup. |
| Resource contention with public app/other services | One-shot low-frequency service, unprivileged user, systemd limits/sandbox, no listening port, monitor CPU/memory/disk. |
| Account email mismatch between Auth and profile | Decide authoritative source; validate profile against Auth provisioning workflow; snapshot address for audit but revalidate before retries. |

## 14. Implementation phases

1. **Decisions and access model:** approve inactive-recipient policy, email source of truth, session month attribution, admin identity rule, Workspace use, and DB credential approach.
2. **Database design:** add private delivery ledger, inactive-email approval history/current state, and restricted report query interface; add admin invariant/protected provisioning; test privileges and RLS boundaries in local/non-production.
3. **Worker core:** implement IST period calculations, catch-up scan, recipient eligibility, keyset pagination, deterministic ordering, HTML/CSV generation, and unit tests with fixtures.
4. **Delivery and resilience:** implement SMTP STARTTLS, response classification, retries, claims/leases, safe `Message-ID`, audit metadata, alerts, and mocked SMTP integration tests.
5. **VM packaging:** dedicated OS account, virtual environment, filesystem layout, secrets, systemd service/timers, sandboxing, journald retention/logrotate, resource limits, and operational runbook. Avoid changes to Caddy, `office-attendance.service`, and unrelated services.
6. **Non-production rehearsal:** validate DB permissions, VM egress, timer timezone, downtime recovery, report payload review, and test mailbox delivery. Obtain company approval before activating real recipient sends.
7. **Controlled production enablement:** deploy via normal change control, first run a dry-run/report-preview mode, verify counts/recipients, then enable schedules and monitor the first cycles.

## 15. Files and migrations expected to change in future phases

Expected only after implementation is separately approved:

- New migration under `supabase/migrations/` for private delivery/approval tables, constraints, indexes, grants, and restricted functions/views.
- New worker directory, for example `reporting_worker/` with Python modules, pinned dependency manifest, unit tests, and safe non-secret configuration example.
- New systemd unit/timer templates and deployment/runbook documentation. These should be deployed to the VM through the approved operations process, not placed into active service paths by this assessment.
- Possibly update `README.md` with high-level reporting behavior and secret handling once behavior is implemented.

No existing source or configuration file needs to be changed for this design document. Existing Phase 4A/4B reporting work should be preserved.

## 16. Unresolved questions requiring approval

1. Should inactive employees continue receiving reports by default only after explicit admin approval tied to their exact current email, as proposed? Who may approve/revoke, and should approvals expire?
2. Is `profiles.email` the authoritative delivery address, or should it be synchronized/validated against Supabase Auth email?
3. Should the report period assign a session by punch-in date (existing monthly behavior), including omission of a session punched in before the period and punched out during it?
4. How should a missed report be handled after a long outage: send every missing period, only the most recent, or require manual approval above a defined backlog age?
5. Who is the designated admin recipient? Should the database enforce one admin or should a protected singleton setting identify the recipient?
6. Has the Workspace administrator approved automated email through this mailbox, including app-password use, recipient volume, attachment handling, and account recovery ownership?
7. Is the VM an acceptable location for a restricted database credential and mail credential, or is an Edge Function/managed worker preferred for stronger isolation?
8. Should reports be attached as CSV, included as a table only, or delivered through a short-lived authenticated download link? CSV attachment is simplest but increases the consequences of mailbox forwarding/retention.
9. What retry ceiling and operational alert destination are desired?

## 17. Review completion and scope confirmation

This is a design proposal only. No source code, SQL migration, package configuration, environment file, VM service, Supabase configuration, or schedule was changed. No production database or VM was contacted. No email was sent.
