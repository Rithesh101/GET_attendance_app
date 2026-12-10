# Phase 4I release package

This directory records a local deployment rehearsal. It is not an authorization to deploy and contains no production secrets or production catalog output.

## Contents

- `PHASE-4I-AUDIT.md` — final decision, findings, privacy/security and requirement checks, SMTP levels, limitations, deployment and rollback sequence.
- `MIGRATION-MANIFEST.md` — complete ordered current migration list and SHA-256 values.
- `MIGRATION-REVIEW.md` — per-migration purpose, dependencies, privilege assumptions, transaction/rerun/locking notes and rollback implications; detailed 111 review.
- `production-preflight.sql` — read-only production checks for an authorized administrator. It requires no application writes and does not print personal email addresses.
- `DEPLOYMENT-CHECKLIST.md` — administrator/application owner split, exact systemd verification commands, controlled SMTP process, activation and post-deployment checklist.
- `INCIDENT-RECOVERY.md` — containment, safe diagnosis, ambiguous-send handling and controlled restoration procedure.

The Ubuntu source runbook is `../RUNBOOK_UBUNTU.md`. It was corrected locally to include migration `20261208011100` and require the preflight. All three timers use UTC; weekly/monthly are 04:00 UTC (09:30 IST), recovery 04:15 UTC (09:45 IST).

Run preflight only against the intended production database from an authorized administrator session after the approved migration change. Do not infer any production result from this package. Validate its output against the frozen checksums and actual organization policy.
