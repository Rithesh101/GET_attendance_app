# Controlled deployment checklist (rehearsal only)

This package does not authorize deployment. The production database, SMTP account, and Ubuntu host must be approved and operated by their owners. Keep application actions separate from administrator actions.

## Before the change window — application/release owner

- [ ] Freeze an identified source revision and compare every SQL file SHA-256 with `MIGRATION-MANIFEST.md`.
- [ ] Build and review the frontend and worker artifacts; exclude `.env`, local credentials, `.venv`, test outputs, and `node_modules`.
- [ ] Confirm all 38 worker unit tests pass; retain output with the release record.
- [ ] Approve exact production sequence and rollback owner. Confirm backup/restore and migration support contacts.
- [ ] Confirm operational alert owner for failed service, retry exhaustion, permanent failures, and credential expiry.

## Administrator actions — database owner

- [ ] Verify a restorable production backup and maintenance window.
- [ ] Apply migrations in manifest order through the approved Supabase process. Do not run SQL ad hoc or edit historical migrations.
- [ ] Run `production-preflight.sql` as an authorized administrator. Every check must pass or have a documented disposition. Verify installed migration history and checksums against the manifest.
- [ ] Confirm exactly one designated active admin and the approved inactive-email approvals through the privacy-preserving admin workflow; do not export addresses.
- [ ] Provision a unique `report_worker` secret through the approved secret channel. Never use `postgres`, `service_role`, an app user, or an owner identity for the worker.
- [ ] Confirm DB endpoint certificate chain, hostname, port, database name, role, `sslmode=verify-full`, CA path (if needed), connection allowance, and network route.

## Administrator actions — Google Workspace owner

- [ ] Approve a dedicated sender mailbox, SMTP AUTH policy, app-password eligibility or another explicitly supported organization-approved credential method, sending quota, and rotation owner.
- [ ] Ensure sender and authenticated mailbox are identical. Provision the secret out-of-band only after approval.
- [ ] Confirm SPF/DKIM/DMARC policy and mailbox/domain authorization. Confirm expected message volumes against actual Workspace limits.

## Administrator actions — Ubuntu 24.04 host owner

- [ ] Confirm Python 3.12, systemd, outbound approved DB and SMTP routes, clock synchronization, CA trust, disk/log retention, and monitoring.
- [ ] Create `office-report`; install app under `/opt/office-attendance-reporting/`; root owns code and venv, service account cannot write them.
- [ ] Install DB URL and SMTP password as root:root mode 0600 systemd credentials; `worker.conf` root:office-report mode 0640. Never enter secrets in shell arguments, terminal transcripts, or logs.
- [ ] Install units as root:root mode 0644. Run the exact `systemd-analyze verify` command below before daemon reload.
- [ ] Review `systemd-analyze security office-attendance-reporting.service` output and any host-specific filesystem/network policy. Confirm runtime lock directory `/run/office-attendance-reporting` and journal access.
- [ ] Run a service-context dry-run. Confirm no SMTP connection, no recipient/report content in logs, reconciled counts as expected, and no unintended queue.
- [ ] Obtain explicit change approval before the first send, because it processes all currently eligible ledger rows and has no arbitrary-recipient override.
- [ ] Conduct a separately approved controlled self-addressed delivery using an authorized period/recipient. A worker start can drain the entire eligible queue; verify queue scope before starting.
- [ ] Only after review, enable weekly, monthly, and recovery timers. Check next UTC runs, persistence behavior, unit state, ledger counts, and alerting.

## Exact unit verification commands (Ubuntu 24.04)

Before copying, verify the staged unit files:

```bash
sudo systemd-analyze verify \
  reporting-worker/deploy/systemd/office-attendance-reporting.service \
  reporting-worker/deploy/systemd/office-attendance-reporting-weekly.timer \
  reporting-worker/deploy/systemd/office-attendance-reporting-monthly.timer \
  reporting-worker/deploy/systemd/office-attendance-reporting-recovery.timer
```

After copying to `/etc/systemd/system/`, verify installed files:

```bash
sudo systemd-analyze verify \
  /etc/systemd/system/office-attendance-reporting.service \
  /etc/systemd/system/office-attendance-reporting-weekly.timer \
  /etc/systemd/system/office-attendance-reporting-monthly.timer \
  /etc/systemd/system/office-attendance-reporting-recovery.timer
```

Then, only with approved change authorization:

```bash
sudo systemctl daemon-reload
sudo systemctl start office-attendance-reporting.service
sudo systemctl status office-attendance-reporting.service --no-pager
sudo journalctl -u office-attendance-reporting.service -n 100 --no-pager
sudo systemctl enable --now office-attendance-reporting-weekly.timer office-attendance-reporting-monthly.timer office-attendance-reporting-recovery.timer
systemctl list-timers --all 'office-attendance-reporting*'
```

Worker exit codes are `0` for a completed run, `1` for database/worker/single-instance failure, `2` for configuration rejection, and `143` when a graceful SIGTERM/SIGINT requests shutdown. Treat `143` during an intentional stop as an operator-initiated shutdown and verify claimed delivery recovery; alert on unexplained exits.

The SQL preflight is read-only and can be run against either an isolated local Supabase database or production. It was not executed in this rehearsal because local Docker access was denied; production execution is explicitly a later administrator action.

## SMTP readiness evidence levels

1. **Fake-client implementation test:** established locally by unit tests. It verifies STARTTLS invocation, certificate-context use, sender matching, single recipient, size guard, and sanitized failures.
2. **SMTP connectivity:** not tested. Requires an approved route from the actual host to `smtp.gmail.com:587`.
3. **Authentication:** not tested. Requires an approved credential and Workspace policy.
4. **Controlled self-addressed delivery:** not tested. Requires explicit Workspace and application/data owner approval.
5. **Actual reporting enabled:** not tested and prohibited in this rehearsal.

## Controlled SMTP procedure (future approved window)

1. Ask the designated admin to confirm the pending ledger rows, period, recipient authorization, active status, approvals, and expected count using the application's approved workflow. The worker will never accept an arbitrary test recipient.
2. Run `--dry-run`; verify no SMTP activity and review only privacy-safe counts/status.
3. For a real smoke test, use an explicitly approved self-addressed account that is also a valid authorized report recipient, and an approved eligible period. Do not fabricate a report or mutate the ledger to create one.
4. Record the approved change ID, time, operator, outcome, and message identifier only if the service returns a safe identifier. Never record credentials, message body, attendance data, or recipient in general logs.
5. Confirm the resulting delivery status and inbox receipt; understand SMTP acceptance followed by a worker crash may cause a duplicate on retry.

## Post-deployment verification

- [ ] All four units parse; service exits 0 for a clean run; no timer/job overlap or stale lock.
- [ ] Weekly fires Monday 04:00 UTC (09:30 IST), monthly fires day 1 at 04:00 UTC (09:30 IST), recovery fires daily 04:15 UTC (09:45 IST). All use persistent catch-up; inspect catch-up immediately after outages.
- [ ] `journalctl` contains structured operational events only; no emails, attendance fields, coordinates, SQL connection strings, SMTP responses, or report contents.
- [ ] Ledger counts/status and expired leases are reviewed by the database owner without granting direct table access to `report_worker`.
- [ ] Employee delivery reaches only that employee; admin delivery reaches only the active designated admin. Validate approval revocation and email-change suppression via controlled test fixtures in non-production before release.
- [ ] Retry/backoff, permanent-failure, and ambiguous SMTP outcome alert routes are monitored and owned.
- [ ] Restore and application rollback path remains available. Database rollback is separate and may not be safe.
