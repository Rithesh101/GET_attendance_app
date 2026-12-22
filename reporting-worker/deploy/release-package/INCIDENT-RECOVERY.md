# Reporting worker incident recovery

This is an operator procedure for an approved production incident. It is not an instruction to deploy. The database owner controls ledger inspection and migrations; the Ubuntu owner controls units and host; the designated admin/application owner controls recipients and approval state.

## Contain new deliveries

1. Incident commander records incident/change ID and names a database owner, Ubuntu owner, and designated-admin contact.
2. Ubuntu owner disables all reporting timers to prevent new starts:

   ```bash
   sudo systemctl disable --now office-attendance-reporting-weekly.timer office-attendance-reporting-monthly.timer office-attendance-reporting-recovery.timer
   ```

3. Check whether the oneshot is active. If active, allow its current delivery to finish where safe; request graceful stop with `sudo systemctl stop office-attendance-reporting.service`. Do not hard-kill unless immediate containment requires it. A deliberate worker SIGTERM exits 143 after the current delivery and does not claim another row.
4. Preserve journald and database audit records under approved retention. Do not copy message bodies, CSVs, recipients, credentials, or attendance data into tickets.

## Classify without exposing private data

- Review structured worker event/category, unit result, counts, timestamps, safe SMTP code and delivery status. Do not use verbose raw SMTP or PostgreSQL errors that may expose addresses or connection details.
- For configuration exit 2, inspect variable presence and file owner/modes without printing contents. Check `worker.conf`, systemd credential references, TLS mode/CA path, mailbox/sender equality, and role name.
- For DB/worker exit 1, verify approved network path, DB availability, migration/preflight results, role status and RPC grants. Never swap in `postgres`, `service_role`, or another privileged identity.
- For SMTP authentication/TLS errors, keep timers disabled, validate Workspace policy and rotate credentials via the approved secret channel. Do not probe production SMTP without administrator authorization.
- For recipient permanent failures, the designated admin corrects profile/approval state through the approved application workflow. Do not edit the ledger directly.

## Ambiguous send or duplicate risk

If SMTP accepted a message but the worker failed before recording acceptance, the ledger may retry after lease recovery and send a duplicate. Keep timers disabled. The database owner should review attempt status and timestamps through the approved privacy-safe process; the designated admin coordinates any recipient communication. Do not mark a row sent manually based on assumptions.

Expired claims are recovered by the worker RPC with bounded retry/backoff and a five-attempt ceiling. Allow only an approved operator-triggered recovery run after the incident is understood. A delivery older than 30 days remains blocked unless a designated admin explicitly authorizes the historical period with reason.

## Restore service

1. Application owner restores the last compatible reviewed code and unit files. Database owner applies an approved forward fix if function behavior or grants are the cause.
2. Run `systemd-analyze verify` on all four units. Confirm root ownership/modes and secret files without printing secret contents.
3. Run a non-sending dry-run under the `office-report` service context and review the safe output.
4. Database owner validates ledger status, expired claims, current designated admin and approvals. Preserve attendance and reporting history.
5. Change approver documents approval to resume. Enable timers, verify their next UTC runs, inspect unit state and ensure alerts are active.

## Data and migration safety

Do not delete delivery, attempt, approval, designation audit, or attendance records to clear an incident. Application rollback and unit disablement are separate from database rollback. Database rollback is allowed only under an independently reviewed backup/restore or safe reversible-change plan; otherwise use a forward-only correction. See `MIGRATION-REVIEW.md` and `PHASE-4I-AUDIT.md`.
