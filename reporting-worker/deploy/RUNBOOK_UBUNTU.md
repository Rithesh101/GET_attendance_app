# Ubuntu 24.04 deployment runbook

This deploys files only when an operator runs the commands below. It does not authorize a production deployment. The worker calls the private PostgreSQL RPCs as `report_worker`; it never uses the Supabase service-role key. All times in timer files are UTC.

## Schedule and recovery behavior

- Weekly timer: Monday 04:00 UTC (09:30 Asia/Kolkata), for the complete Monday–Sunday week that just ended.
- Monthly timer: first calendar day at 04:00 UTC (09:30 Asia/Kolkata), for the complete previous calendar month.
- Recovery timer: daily at 04:15 UTC. Every send invocation also recovers expired claims and reconciles due periods before draining eligible deliveries.
- SQL reconciliation automatically enqueues complete periods while their scheduled time is less than 30 days old. Older periods enter only through the designated-admin historical authorization function. Reconciliation and the database unique constraint/idempotency key prevent a second ledger row for the same period, scope, and recipient.
- Each invocation claims and processes multiple deliveries until no eligible row remains, is stopped, or reaches its configured run limit. PostgreSQL claim leases and the local OS lock protect concurrent workers. The service uses a 30-minute lease and 20-minute worker limit.
- Weekly, monthly, and recovery timers all start the same oneshot service. When two timers coincide, systemd coalesces active start jobs and SQL period keys remain idempotent.

## 1. Ubuntu prerequisites

Run as a deployment administrator with sudo. Confirm outbound TCP 5432 to the Supabase database and TCP 587 to `smtp.gmail.com` are already allowed by company policy; this runbook does not change firewall rules.

```bash
sudo apt-get update
sudo apt-get install --yes python3 python3-venv python3-pip ca-certificates
systemd --version
```

Python 3.12 is supplied by Ubuntu 24.04. No PostgreSQL client is needed by the worker. A client such as `psql` can be installed through the approved server package process for operator queries.

## 2. Create a dedicated account and directories

```bash
sudo groupadd --system office-report
sudo useradd --system --gid office-report --home-dir /nonexistent --shell /usr/sbin/nologin office-report
sudo install -d -o root -g office-report -m 0750 /opt/office-attendance-reporting
sudo install -d -o root -g office-report -m 0750 /opt/office-attendance-reporting/app
sudo install -d -o root -g office-report -m 0750 /etc/office-attendance-reporting
sudo install -d -o root -g root -m 0700 /etc/office-attendance-reporting/credentials
sudo install -d -o root -g office-report -m 0750 /etc/office-attendance-reporting/ca
```

The application and virtual environment are root-owned and read-only to the service. systemd creates `/run/office-attendance-reporting` at each run for the process lock. Logs go to journald; no attendance data or reports are written to disk.

## 3. Install the application and virtual environment

From a reviewed source checkout or approved release artifact, copy only the worker package and requirements file. Do not copy `.env`, local credentials, or the frontend build output.

```bash
sudo install -d -o root -g office-report -m 0750 /opt/office-attendance-reporting/app/reporting-worker
sudo cp -a reporting-worker/app reporting-worker/requirements.txt /opt/office-attendance-reporting/app/reporting-worker/
sudo chown -R root:office-report /opt/office-attendance-reporting/app/reporting-worker
sudo find /opt/office-attendance-reporting/app/reporting-worker -type d -exec chmod 0750 {} +
sudo find /opt/office-attendance-reporting/app/reporting-worker -type f -exec chmod 0640 {} +
sudo python3 -m venv /opt/office-attendance-reporting/venv
sudo /opt/office-attendance-reporting/venv/bin/pip install --upgrade pip
sudo /opt/office-attendance-reporting/venv/bin/pip install -r /opt/office-attendance-reporting/app/reporting-worker/requirements.txt
sudo chown -R root:office-report /opt/office-attendance-reporting/venv
sudo chmod -R o-rwx /opt/office-attendance-reporting/venv
```

For a controlled/offline environment, prebuild and review a wheelhouse and install using `pip install --no-index --find-links ...`; pin and approve dependencies according to company policy.

## 4. Configure database access

Before scheduling, confirm every reporting migration in the release manifest, through `20261208011100_enqueue_period_touched_row_count.sql`, has been applied through the normal Supabase migration process. Run the production preflight SQL from the release package and review every failed check. Confirm the `report_worker` role has only the intended private function grants and has a dedicated credential. This staging release accepts only the approved staging direct host `db.irsmmxgwzvoxlsmolhjk.supabase.co` (port 5432, username `report_worker`) or the verified Asia-South-1 Session Pooler host `aws-1-ap-south-1.pooler.supabase.com` (port 5432, database `postgres`, username `report_worker.irsmmxgwzvoxlsmolhjk`). Both require `REPORT_EXPECTED_PROJECT_REF=irsmmxgwzvoxlsmolhjk`; any other remote host/ref fails before connecting. For the Session Pooler, set `REPORT_DATABASE_SSLROOTCERT=/etc/office-attendance-reporting/ca/supabase-prod-ca.crt` to the Supabase CA certificate downloaded from the staging project's Database SSL Configuration page. Keep `sslmode=verify-full` enforced by the worker; do not replace it with `require` or disable certificate verification. The configured CA file must be readable by the service account.

Create the root-only credential file, then populate it with `sudoedit` (do not put its value in a shell command):

```bash
sudo install -o root -g root -m 0600 /dev/null /etc/office-attendance-reporting/credentials/database-url
sudoedit /etc/office-attendance-reporting/credentials/database-url
sudo chown root:root /etc/office-attendance-reporting/credentials/database-url
sudo chmod 0600 /etc/office-attendance-reporting/credentials/database-url
```

The file contains one PostgreSQL URL line, e.g. the structural form `postgresql://report_worker:<URL-ENCODED-PASSWORD>@<approved-host>:5432/<database>`. Replace placeholders in the editor; never paste a real URL into a terminal command, ticket, or Git file. systemd copies it into a private per-service credential directory for the process.

For the Session Pooler, install the CA certificate downloaded from the staging project's **Database → SSL Configuration** page. The service account needs read/traverse access to this public certificate, but not to the credentials directory:

```bash
sudo chown root:office-report /etc/office-attendance-reporting/ca
sudo chmod 0750 /etc/office-attendance-reporting/ca
sudo chown root:office-report /etc/office-attendance-reporting/ca/supabase-prod-ca.crt
sudo chmod 0640 /etc/office-attendance-reporting/ca/supabase-prod-ca.crt
sudo chown root:office-report /etc/office-attendance-reporting
sudo chmod 0750 /etc/office-attendance-reporting
sudo chown root:root /etc/office-attendance-reporting/credentials
sudo chmod 0700 /etc/office-attendance-reporting/credentials
```

The worker configuration sets `REPORT_DATABASE_SSLROOTCERT` to this certificate path. The worker enforces `sslmode=verify-full` and the exact approved staging hostname; the certificate file is never treated as a secret.

## 5. Configure Gmail Workspace credentials

Have the Workspace administrator approve SMTP access for a dedicated reporting mailbox and confirm the app-password policy. Provision the approved app password through the organization's secret handling process. The sender and authenticated account must be the same mailbox.

```bash
sudo install -o root -g root -m 0600 /dev/null /etc/office-attendance-reporting/credentials/smtp-password
sudoedit /etc/office-attendance-reporting/credentials/smtp-password
sudo chown root:root /etc/office-attendance-reporting/credentials/smtp-password
sudo chmod 0600 /etc/office-attendance-reporting/credentials/smtp-password
sudo install -o root -g office-report -m 0640 reporting-worker/deploy/worker.conf.example /etc/office-attendance-reporting/worker.conf
sudoedit /etc/office-attendance-reporting/worker.conf
```

Edit only the mailbox placeholders and approved non-secret settings. Keep the password out of `worker.conf`; systemd passes it through `LoadCredential`. The worker never logs either credential, the database URL, recipients, or report contents.

## 6. Install and validate systemd files

Copy the supplied units from `reporting-worker/deploy/systemd/` to `/etc/systemd/system/`:

```bash
sudo install -o root -g root -m 0644 reporting-worker/deploy/systemd/office-attendance-reporting.service /etc/systemd/system/
sudo install -o root -g root -m 0644 reporting-worker/deploy/systemd/office-attendance-reporting-weekly.timer /etc/systemd/system/
sudo install -o root -g root -m 0644 reporting-worker/deploy/systemd/office-attendance-reporting-monthly.timer /etc/systemd/system/
sudo install -o root -g root -m 0644 reporting-worker/deploy/systemd/office-attendance-reporting-recovery.timer /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/office-attendance-reporting.service /etc/systemd/system/office-attendance-reporting-weekly.timer /etc/systemd/system/office-attendance-reporting-monthly.timer /etc/systemd/system/office-attendance-reporting-recovery.timer
sudo systemctl daemon-reload
```

Review the service hardening and secret file ownership with the server administrator before enabling timers. The service is `Type=oneshot`, `Restart=no`, has a 22-minute systemd start timeout and 2-minute stop grace period, and runs under `office-report` with filesystem, kernel, privilege, and address-family restrictions. systemd writes stdout/stderr to the journal.

## 7. Manual dry-run and controlled send test

Dry-run reconciles periods, previews at most one eligible delivery in a rolled-back transaction, and never contacts SMTP. First review its output, which contains no recipient or report content:

```bash
sudo systemd-run --wait --pipe --collect --unit=office-report-dry-run \
  --property=User=office-report --property=Group=office-report \
  --property=WorkingDirectory=/opt/office-attendance-reporting/app/reporting-worker \
  --property=RuntimeDirectory=office-attendance-reporting \
  --property=EnvironmentFile=/etc/office-attendance-reporting/worker.conf \
  --property=Environment=REPORT_JOB_NAME=manual-dry-run \
  --property=Environment=REPORT_DATABASE_URL_FILE=%d/database-url \
  --property=LoadCredential=database-url:/etc/office-attendance-reporting/credentials/database-url \
  /opt/office-attendance-reporting/venv/bin/python -m app.worker --dry-run
```

For the controlled send test, coordinate a real authorized recipient and approved period with the designated admin. There is no arbitrary-recipient override by design. Inspect pending deliveries and verify period/scope eligibility before starting the same oneshot service:

```bash
sudo systemctl start office-attendance-reporting.service
sudo systemctl status office-attendance-reporting.service --no-pager
sudo journalctl -u office-attendance-reporting.service -n 100 --no-pager
```

This send can deliver all currently eligible ledger rows, so use it only after the designated admin confirms the queue and timing. It does not create a fake test report.

## 8. Enable timers and inspect operation

Enable all timers only after the manual dry-run and controlled operational review:

```bash
sudo systemctl enable --now office-attendance-reporting-weekly.timer office-attendance-reporting-monthly.timer office-attendance-reporting-recovery.timer
systemctl list-timers --all 'office-attendance-reporting*'
systemctl status office-attendance-reporting-weekly.timer office-attendance-reporting-monthly.timer office-attendance-reporting-recovery.timer --no-pager
systemctl status office-attendance-reporting.service --no-pager
journalctl -u office-attendance-reporting.service --since '7 days ago' --no-pager
```

Operator SQL below should be run by an authorized database operator using the approved admin connection. It returns counts and period/status metadata only, no recipient addresses or attendance data:

```sql
select delivery_status, report_type, count(*)
from reporting_private.report_deliveries
group by delivery_status, report_type
order by delivery_status, report_type;

select report_type, delivery_status, count(*)
from reporting_private.report_deliveries
where delivery_status in ('pending', 'retryable_failed', 'permanent_failed')
group by report_type, delivery_status
order by report_type, delivery_status;

select count(*) as expired_claims
from reporting_private.report_deliveries
where delivery_status = 'processing' and lease_expires_at <= clock_timestamp();
```

Do not grant `report_worker` direct table access for these inspections. It recovers expired claims by calling the restricted recovery RPC at the start of each send run.

## 9. Failure recovery

- **Configuration exit 2:** inspect `worker.conf`, the two credential file paths/modes, database role name, and mailbox identity. Do not print credential files. Correct the source and rerun dry-run.
- **Database/worker exit 1:** inspect safe journal event/category fields, database availability and approved network path. Never switch to a privileged database role. A failed claimed row remains leased until expiry and is then recovered using the SQL retry backoff/attempt ceiling.
- **SMTP authentication/TLS failure:** the current delivery is recorded retryable, the SMTP guard is released in `finally`, and the worker stops so additional mail is not attempted. Fix or rotate credentials, then allow the next recovery run or have an operator inspect the retry schedule.
- **Recipient-specific 4xx/5xx:** 4xx is retried according to the database backoff; 5xx becomes permanent. A designated admin should correct recipient/profile state through the established process. Do not edit the ledger manually.
- **SIGTERM/upgrade:** the worker finishes its current delivery and guard cleanup, then stops before claiming another one. If hard-killed, lease recovery handles the claim. SMTP acceptance followed by a crash before database acknowledgement is inherently ambiguous and can produce a duplicate on retry; exactly-once delivery is not guaranteed.
- **Period older than 30 days:** request designated-admin authorization with reason through the approved application/database function. The worker does not bypass the authorization policy.

## 10. Credential rotation

Stage the replacement credential in the approved secret manager, update the root-only credential file using `sudoedit`, re-check owner/mode, then run the dry-run. Gmail authentication cannot be fully verified without an authorized send; coordinate an approved controlled delivery. Database and SMTP credentials are read at each service start, so no daemon restart is necessary. Revoke the old credential only after the controlled check succeeds.

## 11. Upgrade and rollback

1. Record current release/version and timer states; allow the active oneshot to finish or stop it with SIGTERM.
2. Back up the root-owned application directory and virtualenv metadata to the approved server backup location (exclude credentials and reports; neither is in that directory).
3. Install the reviewed release into a versioned `/opt/office-attendance-reporting/releases/<version>/` directory, recreate its venv and install the reviewed requirements, then update the `app` symlink during a quiet period.
4. Run `systemd-analyze verify`, `daemon-reload`, a dry-run, and inspect logs before resuming timers.
5. Roll back by restoring the previous symlink/release and compatible reviewed unit files, then verify and run dry-run. Database migrations, if any, require their own separately approved migration/rollback plan; do not reverse them as part of an application rollback.

## Security review and production checklist

- [ ] Approved production DB host, CA trust, least-privilege `report_worker` credentials, and required migrations verified by the database owner.
- [ ] Designated active admin and historical authorization process verified.
- [ ] Workspace SMTP access, mailbox, app-password policy, quotas, and rotation owner approved.
- [ ] Secrets are root-owned mode 0600; config is root-owned mode 0640; app and venv are root-owned and not writable by the service account.
- [ ] Unit files pass `systemd-analyze verify`; service runs as `office-report` with hardening active.
- [ ] Dry-run reviewed; controlled real send explicitly approved; journal privacy checked.
- [ ] Weekly, monthly, and recovery timers show expected next UTC run. Persistent catch-up is understood and ledger idempotency checked.
- [ ] Alerting/ownership for failed units, permanent failures, retry exhaustion, and credential expiry is documented by operations.
- [ ] Backup, restore, upgrade and rollback owners are assigned.

No production server, database, credential, systemd service, firewall, or SMTP delivery was changed as part of preparing these artifacts.
