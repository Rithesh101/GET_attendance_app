# Attendance reporting worker

This is a one-shot Python worker for the local Supabase reporting ledger. It connects only as `report_worker` and calls the functions defined under `supabase/migrations/`; it does not query application tables directly or use the Supabase service-role key.

## Local setup

Use Python 3.11 or newer. From this directory, create and activate a virtual environment, then install the PostgreSQL driver:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

Set the required environment variables in the process environment or a secrets manager. `.env.example` contains placeholders only; the worker does not auto-load `.env` files. Do not place credentials in source control.

The database URL must name the `report_worker` role. The local Phase 4E role currently has no password, so local execution requires an operator to provision a local-only password through an approved secret channel. The worker intentionally refuses to substitute `postgres`, `supabase_admin`, or another identity.

When local Docker is available, a trusted database administrator can set the local-only worker password from an interactive `psql` session with `\password report_worker`; enter it at the hidden prompt and store it in a local secret manager. Do not put a password in a SQL command, shell history, migration, or this repository. This phase does not provision a password.

For local PostgreSQL, `REPORT_DATABASE_SSLMODE=disable` is accepted only for loopback hosts. Hosted connections require `REPORT_ENVIRONMENT=staging` or `production`; the selector, expected project ref, exact Session Pooler host, project-qualified worker username, port 5432, `/postgres` database, `verify-full`, and an existing absolute CA certificate path must all match the selected environment before the connector runs. Staging is pinned to `irsmmxgwzvoxlsmolhjk` / `aws-1-ap-south-1.pooler.supabase.com`; production is pinned to `hvncsmosxmyrnrwrouao` / `aws-1-ap-southeast-2.pooler.supabase.com`. A credential URL or project ref from the other environment is rejected. Keep each environment's URL credential and CA file separate. The previous direct staging endpoint remains accepted when selected as staging.

## Configuration

Required for both modes:

- `REPORT_DATABASE_URL`: PostgreSQL URL for `report_worker`.
- `REPORT_DATABASE_SSLMODE`: local `disable` or `verify-full`; non-local must be `verify-full`.
- Hosted only: `REPORT_ENVIRONMENT`, `REPORT_EXPECTED_PROJECT_REF`, and `REPORT_DATABASE_SSLROOTCERT` must match the selected environment. See `deploy/worker.conf.example` and `deploy/worker.production.conf.example`.

Required only for `--send`:

- `REPORT_SMTP_HOST`: must be `smtp.gmail.com`.
- `REPORT_SMTP_PORT`: must be `587`.
- `REPORT_SMTP_USERNAME`, `REPORT_SMTP_PASSWORD`: Workspace SMTP credentials.
- `REPORT_SMTP_FROM`: must match the authenticated Workspace account.

Optional controls: `REPORT_SMTP_TIMEOUT` (default 30 seconds), `REPORT_DELIVERY_LEASE_SECONDS` (default 300, accepted range 60–1800), and `REPORT_LOG_LEVEL` (default `INFO`). Never log or paste the database URL or SMTP password.

## Run modes

Run from this directory after activating the virtual environment:

```powershell
python -m app.worker --dry-run
```

Dry-run reconciles due periods, claims one candidate inside a short transaction, validates and fetches it through the reporting functions, renders the HTML and CSV in memory, and rolls the claim back. It never opens an SMTP connection or records a send attempt.

Sending is explicit and processes eligible deliveries until none remain:

```powershell
python -m app.worker --send
```

The send mode revalidates each recipient before starting SMTP. `begin_smtp_attempt`, the SMTP exchange, `record_delivery_result`, and `release_smtp_guard` use the same PostgreSQL session so the advisory lock remains valid. No send command is run by tests or automatically by the worker.

## Gmail Workspace behavior

The client uses `smtp.gmail.com:587`, STARTTLS, Python's default certificate-verifying SSL context, UTF-8 MIME, one `To` recipient, an HTML body, and a CSV attachment. The database supplies the recipient and stable Message-ID. Application configuration cannot override either recipient or Message-ID. Serialized messages above 20 MiB are permanently rejected before opening SMTP, leaving headroom below Gmail's commonly enforced message-size ceiling for provider-side encoding.

For an authorized Workspace service mailbox, have the Workspace administrator confirm SMTP access and app-password policy, enable two-step verification where required, create a dedicated app password for the mailbox, and place it in the approved secret manager. Policies may disable app passwords; do not bypass Workspace controls. The worker does not perform credential setup or send a verification email.

SMTP authentication/TLS configuration failures record the current attempt as retryable and stop the process so queued recipients are not drained with broken credentials. 4xx recipient/server responses are retryable; 5xx recipient/data rejection is permanent. A timeout or disconnect during message submission is recorded as an ambiguous retryable result. SMTP acceptance followed by a worker crash can still cause a duplicate; exactly-once delivery is not claimed.

## Tests

The unit suite uses Python's standard library and mocked database/SMTP connections; it sends no mail and requires no database password:

```powershell
python -m unittest discover -s tests -v
```

## Troubleshooting and limitations

- A connection refusal generally means the local Supabase database is stopped. Start the local stack separately; do not use remote/linked Supabase commands.
- A role authentication failure means `report_worker` credentials have not been provisioned. Do not substitute an administrator role.
- SMTP authentication or TLS configuration failures stop the run after recording a retryable result for the current delivery.
- The worker uses `profiles.email`, as specified. The database email-change RPC updates the profile only; Auth/profile synchronization remains an operational prerequisite.
- No temporary report files are created. CSV and HTML content are held in memory and are never logged.
## Scheduled Ubuntu operation

Deployment units, a non-secret configuration example, and the exact Ubuntu 24.04 installation and operations runbook are in [`deploy/`](deploy/RUNBOOK_UBUNTU.md). The weekly, monthly, and daily recovery timers all invoke the same one-shot service. Each send run recovers expired leases, reconciles recent periods, then drains multiple eligible claims. Database period uniqueness and idempotency protect repeated/persistent timer invocations.

The worker supports systemd credential files through `REPORT_DATABASE_URL_FILE` and `REPORT_SMTP_PASSWORD_FILE`. It emits JSON operational logs, takes a kernel-released process lock, handles SIGTERM between deliveries, closes the database connection, and releases the SMTP guard after each attempted send. See the runbook for limits and operator commands.


## Isolated single-delivery operations

For a controlled staging test, use a specific delivery UUID copied from the staging
reporting ledger. These modes are deliberately separate from the queue-draining
`--send` mode:

Preview exactly one delivery without committing its claim or contacting SMTP:

```bash
python -m app.worker --preview-delivery-id <delivery-uuid>
```

Send exactly one delivery UUID:

```bash
python -m app.worker --send-delivery-id <delivery-uuid>
```

The targeted send calls only `reporting_private.claim_delivery_by_id`; it does not
recover expired claims, reconcile periods, call `claim_next_delivery`, or loop over
the queue. PostgreSQL locks and checks only the requested pending/retryable delivery,
applies the same active-employee/inactive-email-approval/designated-admin eligibility
rules, and returns no claim if it is unavailable or ineligible. The existing
recipient-validation and SMTP-guard functions run again before message submission.
The SMTP recipient and Message-ID continue to come from the database, never from CLI
arguments.

Use the preview first, inspect the delivery period/scope and row count in its
structured operational log, and then explicitly run the matching targeted send.
Exit code 3 means the requested delivery could not be claimed or passed eligibility;
exit code 1 means the send did not complete successfully; exit code 0 means SMTP
accepted that single message. SMTP acceptance is not a guarantee of inbox delivery.
