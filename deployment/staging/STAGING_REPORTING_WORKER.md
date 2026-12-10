# Staging reporting worker isolation

The reporting worker is a separate Python service. Build a separate environment and service identity on the selected staging host. Its database connection authenticates as `report_worker` in the staging Supabase DB with TLS verification. It must not use the service-role key or a database owner.

## Configuration

Use names from `reporting-worker/.env.example` and `deploy/worker.conf.example`; supply values out of band:

- `REPORT_DATABASE_URL` or systemd credential file `REPORT_DATABASE_URL_FILE`, never both. URL user exactly `report_worker`; staging host/database only.
- `REPORT_DATABASE_SSLMODE=verify-full`; optionally `REPORT_DATABASE_SSLROOTCERT` for an approved CA.
- `REPORT_SMTP_HOST=smtp.gmail.com`, `REPORT_SMTP_PORT=587`, dedicated staging mailbox in `REPORT_SMTP_USERNAME` and `REPORT_SMTP_FROM` (must match).
- Password via `REPORT_SMTP_PASSWORD` or systemd credential file `REPORT_SMTP_PASSWORD_FILE`, never both.
- `REPORT_SMTP_TIMEOUT`, `REPORT_DELIVERY_LEASE_SECONDS`, `REPORT_MAX_RUNTIME_SECONDS`, `REPORT_LOG_LEVEL`, optional `REPORT_LOCK_FILE`, and `REPORT_JOB_NAME` are operational controls. Run limit must be less than lease.

The database selects recipients from staging profiles/designated-admin state; there is no arbitrary To override. Create only synthetic staging accounts and designate a controlled mailbox admin through the audited workflow. Verify recipient eligibility/queue before sending. Never use real employee addresses. Auth and employee-admin notification email have different SMTP settings.

## Start disabled

Copy only `reporting-worker/app`, `requirements.txt` and reviewed unit files to a staging-only release path. Create a separate Unix account, root-protected credential files, uniquely named unit such as `office-attendance-reporting-staging.service`, and separate logs. Adapt production examples without overwriting or enabling `office-attendance-reporting.service`. Keep staging weekly/monthly/recovery timers absent or disabled until test recipient, schedule and catch-up are explicitly approved.

Run manual `--dry-run` first. It reconciles periods and previews a delivery in a rolled-back transaction; it does not contact SMTP. Review metadata/counts without recipient addresses or report contents. A `--send` run may drain all eligible rows: only run after separate operational approval and confirmation that the controlled staging queue is safe. This preparation does not authorize any send or recurring delivery.

The supplied Ubuntu worker runbook documents service hardening, systemd credentials and journald. Adapt to staging names/paths only after VM discovery. The example timers correspond to weekly Monday and monthly day 1 at 09:30 Asia/Kolkata plus daily recovery; these are examples and must not be copied/enabled without approval.

## Safety checks

- DB host/ref is staging; DB identity is `report_worker`; TLS validates full host.
- Secrets are protected credential files/secret store, never config, command args, repository or logs.
- SMTP identity is staging-only; queue recipient is a controlled test mailbox.
- No timer enabled and no `--send` before separate approval.
- Logs contain metadata only, not recipients, attendance rows, report bodies, URLs or passwords.
- Verify staging service/account/WorkingDirectory/credential paths/log unit/DB host before first run.

## Connectivity verification status (2026-12-10)

The adapter now passes `connect_timeout=5` to Psycopg and checks `session_user='report_worker'` immediately after connecting. A wrong identity closes the connection and fails closed. These checks passed the reporting-worker unit suite (40 tests; the opt-in employee-admin integration remains skipped by default).

On a fresh disposable local Supabase database, the actual `report_worker` login and manual `--dry-run` succeeded with no SMTP configuration. The server had SSL disabled, so this did not verify staging TLS or hostname validation. The fixed-date fixture now enqueues its sample periods explicitly; the fake-SMTP E2E passed with 18 synthetic deliveries, 3 eligible recipient classes, inactive-employee restrictions, report/CSV privacy checks, and no live email. No real report delivery or recurring timer was enabled.

Before a staging worker deployment, run the identity, direct-table-denial, recipient eligibility and dry-run checks with a staging-only credential over `sslmode=verify-full`; confirm a CA chain/hostname match and measure failure/recovery against the five-second connection timeout. The systemd oneshot has `Restart=no`: a connection failure exits within the client timeout and requires an operator rerun (or a separately approved future timer), rather than an automatic retry loop. Keep SMTP delivery manual and disabled until the designated staging mailbox and a separate send approval are in place.
