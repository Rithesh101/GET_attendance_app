# Phase 4I production readiness audit

**Decision: READY WITH CONDITIONS. No deployment was performed.** The code and package are suitable for a controlled change only after all gates below are closed. Production catalog state, DB network connectivity, SMTP connectivity/authentication/delivery, and Ubuntu systemd runtime have not been tested and are not claimed.

## Findings

### Critical blockers before any production send

1. **Production database state is unknown.** Production was not contacted. The migration sequence, `report_worker` role, grants, designated admin, approval state, constraints, and migration history must pass `production-preflight.sql` when run separately by an authorized database administrator. No catalog result is inferred here.
2. **Google Workspace SMTP readiness is unproven.** Only the fake SMTP client test is established. SMTP network connectivity, Workspace authentication policy, credential acceptance, controlled delivery, quotas and sender authorization remain open.
3. **Ubuntu/systemd runtime is unproven.** This Windows host cannot run systemd; WSL access is denied. Units received static review only. Run the supplied `systemd-analyze verify` commands on Ubuntu 24.04 and rehearse service-context dry-run before enabling timers.
4. **First send can drain the full eligible queue.** The manual service start is not a one-recipient smoke test. The designated admin and application operator must inspect queue scope/periods and approve the send; the controlled test must use an authorized self-addressed account already eligible under policy.
5. **DB-backed local integration remains unverified.** The 38 Python unit tests and 9 frontend tests pass. Worker `local_e2e.py`, `local_concurrency.py`, and `supabase/tests/reporting_*.test.sql` require local Supabase and were not run because Docker/WSL access was denied. Run the Python harnesses and SQL regression scripts against an isolated synthetic local fixture before production approval.

### High-risk findings

- `20261208011100` is a forward replacement of `enqueue_period` and retains the existing signature. Its count is rows upserted/touched, including conflict updates that do not change business values because `updated_at` changes. It counts employee and admin ledger rows. Reconciliation remains duplicate-resistant via unique constraints/idempotency. This metric is not “business state transitions.”
- The deployment runbook omitted `20261208011100`. It has been corrected in this working tree; the release checklist requires every manifest migration and preflight pass.
- Gmail SMTP App Passwords depend on account 2-Step Verification and may be unavailable under Workspace policy. Google describes app passwords as less secure and not recommended where OAuth is available. Obtain Workspace administrator approval for the chosen SMTP AUTH method before credential provisioning.
- SMTP submission acceptance followed by process/database failure is ambiguous and can cause duplicate delivery on retry. Exactly-once delivery is not guaranteed.
- The ordinary reporting index migration uses non-concurrent `CREATE INDEX` and can block writes while it builds. Check production table size and schedule window before applying.

### Non-blocking observations

- The local root `.env` is ignored by `.gitignore` and is not tracked. Its contents were not displayed. The worker `.gitignore` excludes `.env`, virtualenv and Python cache artifacts. Test credentials found in test code are clearly synthetic. No production credential was emitted in this audit.
- Worker config reads systemd credential files, redacts secret fields in repr, enforces `report_worker`, prohibits remote TLS downgrade, requires `smtp.gmail.com:587`, and requires sender/authenticated mailbox match. `sslmode=verify-full` and CA verification are used for non-local DB connections.
- Worker database adapter issues only fixed, parameterized reporting RPC calls; it has no direct application-table SQL. Worker role is intended to receive execute grants only. Confirm effective production privileges via preflight.
- Function bodies use explicit `SECURITY DEFINER` ownership and pinned `pg_catalog`-first search paths. Owner-role column privileges and every live function ACL still require catalog preflight.
- Service runs as `office-report`, root-owned code/venv, root-only systemd credentials, journald logging, `/run` runtime lock, filesystem/kernel hardening, no automatic restart. Runbook file modes are recommendations; host verification is still required.
- SMTP uses STARTTLS with Python's default verified SSL context, 30-second timeout, 20 MiB encoded-message guard, a single database-authorized recipient, and database retry/backoff. Gmail can enforce user/domain-specific sending limits and temporary recipient throttling; monitor 4xx/5xx and avoid catch-up bursts. Google Workspace limits are account/edition/policy dependent; confirm exact limits with Workspace admin.
- Local Supabase Vector state/logs could not be read because Docker Desktop's engine pipe denied access. `supabase/config.jsonc` has Vector Buckets enabled, but neither the reporting worker nor app code/migrations refer to vector functionality; the worker uses PostgreSQL RPC and the frontend uses Supabase APIs. On repository evidence this local optional Supabase feature does not block reporting deployment. Its actual restart cause remains unverified; do not delete volumes or disable it to clear health status.

## Requirement-by-requirement result

| Requirement | Assessment |
|---|---|
| Weekly Monday 09:30 IST, prior Monday–Sunday | Timer is Monday 04:00 UTC. SQL period logic uses complete prior week; static check. |
| Monthly first day 09:30 IST, previous month | Timer is day 1 at 04:00 UTC. SQL period logic uses previous calendar month; static check. |
| Daily recovery at 09:45 IST | Recovery timer 04:15 UTC = 09:45 IST; worker calls expired-claim recovery before reconciliation/claims. |
| 30-day automatic reconciliation | SQL checks `scheduled <= now < scheduled + 30 days`; older periods use admin authorization. |
| Employee receives own rows; admin gets designated active admin report | Separate claim-scoped RPCs, recipient validation and DB contexts; production effective state requires preflight and controlled non-prod regression evidence. |
| Inactive employee explicit email approval | Grants/events tied to exact email snapshot; require approved grant; revocation/email-change suppress pending deliveries. |
| Attendance retained | Reporting adds ledger/history; no retention/deletion of attendance records. |
| No GPS, percentages, late/absence/hours calculations | Report builders export punch-in/out/status only; no GPS fields or derived attendance metrics. |
| Open sessions | Punch-out remains blank and status Open; no fabricated timestamp. |
| Email changes invalidate prior approval | Audited profile email RPC revokes matching grants and suppresses eligible pending rows. Verify via DB regression and preflight. |
| Revocation prevents pending delivery | Revocation path suppresses unsent rows; claim validation rechecks recipient immediately before SMTP guard. |

## Security and privacy review

- No hardcoded production credentials found in worker config/migrations or deployment files. The tracked project frontend `.env` remains ignored and untracked; inspect locally through approved secret scanning if needed without printing values. No credential values were included here.
- Database URL requires `report_worker`, has no query/fragment parameters, and remote hosts require `verify-full`; URL password must be URL encoded. Worker must never receive Supabase service-role or `postgres` credentials.
- Worker has no direct app-table SQL and no direct ledger queries. Its narrow RPC surface returns report rows only after claim token and scope checks.
- Log fields contain run/job IDs, counts, durations, safe categories, delivery IDs and SMTP status/error codes. No recipient, attendance content, URL, password or raw exception detail is deliberately logged. Review journal access/retention on host.
- Employee/admin CSV has formula-injection escaping. HTML names and values are escaped. No GPS output. No disk persistence of reports.
- Root `.gitignore` ignores `.env`/`.env.*` with `.env.example` exception. Worker ignore excludes `.env`, `.venv`, caches. `.env` is not tracked.

## Gmail configuration and operational limits

- Host: `smtp.gmail.com`, TCP 587, EHLO, STARTTLS, EHLO, SMTP AUTH via Python `smtplib.login`; Python selects an advertised mechanism supported by the server (the implementation does not pin one). TLS certificate validation uses `ssl.create_default_context()`.
- Authenticated mailbox must exactly match `REPORT_SMTP_FROM`; sender is not arbitrary. One recipient is sent per message and must pass the database recipient validation.
- Use an organization-approved Google Workspace SMTP AUTH method. If using an App Password, Google requires 2-Step Verification; Workspace policy can disable it. Store it only in root:root mode 0600 systemd credential file and rotate through the approved secret process.
- 30 sec socket timeout; DB retry schedule is 1, 5, 15, then 60 minutes, bounded by five attempts. Auth/TLS failures halt a batch; recipient 4xx retry, 5xx permanent. A timeout/disconnect during submission is marked ambiguous and retryable; a duplicate can occur if Google accepted the message. Message is rejected locally above 20 MiB serialized; this is intentionally below Workspace's documented 25 MB total message-content-and-attachment limit for Business/Education and Enterprise Standard. Google's current Workspace page lists up to 2,000 messages/user/day for paid accounts (500 for trial accounts), SMTP submission at 100 recipients per message, daily/recipient limits applied over a rolling 24 hours, and limits subject to change; this worker sends one recipient per message. Confirm actual edition, trial status, admin rules, and quotas with tenant admin before launch. [Google Workspace sending limits](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace).
- Levels: (1) fake-client implementation tested; (2) connectivity not tested; (3) authentication not tested; (4) controlled self-delivery not tested; (5) production reporting not enabled.

Google's current guidance says App Passwords require 2-Step Verification and are a less-secure compatibility option; Workspace administrators may disallow them. Check [Google App Password requirements](https://support.google.com/accounts/answer/185833) and [Google Workspace sending limits](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace) for the tenant/account policy at change time. Google also documents message-size and SMTP failure codes in its [SMTP error reference](https://support.google.com/mail/answer/3726730).

## Runtime and Vector investigation limits

- Static inspection confirms unit names/paths/environment variables are internally aligned: `office-attendance-reporting.service`, `/opt/office-attendance-reporting/`, `/etc/office-attendance-reporting/worker.conf`, credential names `database-url` and `smtp-password`, `office-report`, and `/run/office-attendance-reporting/worker.lock`.
- Timer persistence is `Persistent=true`. Review missed-run catch-up behavior with the database owner before enabling; it can cause catch-up reconciliation, though unique keys protect row duplication.
- systemd was not runtime-validated. Exact Ubuntu commands and checklist are in `DEPLOYMENT-CHECKLIST.md`.
- Docker state/log read failed with engine pipe access denied; WSL status failed with access denied. Vector Buckets are enabled in local Supabase config and appear unrelated to reporting. No container restart cause is asserted. No volumes were touched.
- Python worker unit suite: 38 passed. Frontend Node suite: 9 passed. DB-backed worker harnesses and SQL regression scripts: not run; local DB unavailable. Production database unchanged and uncontacted.

## Exact sequence after gates close

1. Release owner freezes source/artifact and confirms migration SHA-256 manifest.
2. Database owner checks backup and change window, applies full migration order, then runs preflight. Resolve every failed check before proceeding. Confirm admin and approval state without exporting personal addresses.
3. Workspace owner approves SMTP AUTH and sender/domain/quota policy; credentials provisioned out-of-band only after approval.
4. Ubuntu owner provisions dedicated user, directories, root-owned code/venv, `worker.conf`, and systemd credentials with stated owner/modes. No secrets in shell history.
5. Install units; run `systemd-analyze verify`; reload systemd only after approval; run non-sending dry-run under service context and inspect safe logs/ledger counts.
6. Application operator and designated admin inspect the entire eligible queue and approve the controlled self-addressed authorized send. Confirm delivery and no unexpected recipients. This one-shot can process more than the smoke-test row.
7. Change approver authorizes activation. Enable all three persistent timers and verify next UTC run, service/timer states, logs, ledger counts, alerts and rollback owner.

## Exact rollback sequence

1. Stop/disable all three timers first; prevent new service starts. Allow an active delivery to finish where safe; use SIGTERM for graceful shutdown. Do not hard-kill unless incident containment requires it.
2. Revert application code/unit files to the previous reviewed compatible release; run `systemd-analyze verify`; reload systemd; run dry-run. Keep credentials and the delivery ledger intact.
3. If the application release introduced only function-body errors, issue an approved forward-fix (`CREATE OR REPLACE`) where possible. Do not drop ledger/history, enums, roles, policies, grants, or attendance objects as a reflexive rollback.
4. Database rollback requires a separate database-owner plan and backup/restore decision. It is safe only after proving no dependent app state/data would be lost. Migrations that create audit/delivery state are not generally down-migratable. Preserve ledger/history and attendance records.
5. If sends are ambiguous, inspect delivery attempts/status via authorized privacy-safe operations, hold timers, and coordinate recipient communication. SMTP acceptance may have occurred despite missing DB acknowledgement; duplicate retry is possible.
6. Re-enable only after release/change owner approval, successful verification and an incident record.

## Final gate owners

- Database owner: apply migration list, run preflight, approve role/ACL/admin-state results.
- Workspace administrator: approve SMTP AUTH, app-password eligibility (if selected), sender identity, sending quotas, policy and rotation.
- Ubuntu/operations owner: validate host prerequisites, unit syntax/security, secret modes, dry-run, monitoring and backup/restore.
- Designated admin + application owner: inspect recipients/periods/authorization and explicitly approve controlled send and historical period handling.
- Change approver: authorize any production migration, service/timer activation, and rollback action.
