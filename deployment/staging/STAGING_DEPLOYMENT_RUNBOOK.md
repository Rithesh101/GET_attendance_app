# Staging deployment preparation runbook

This runbook is for a later reviewed deployment. No step has been run against a VM or hosted project. Replace placeholders only after confirming they are staging resources. Never paste secrets into commands, history, tickets or logs. Stop if the target cannot be positively identified as staging.

Hosted Supabase commands must use explicit project refs as described in `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md`. First-admin setup uses `STAGING_ADMIN_BOOTSTRAP.md` only after its security review and all disposable acceptance tests pass. Database connectivity is currently on hold; review `STAGING_DATABASE_CONNECTIVITY.md` before any function deployment.

## A. Read-only VM discovery (no SSH performed in this phase)

An authorized operator can run these over the approved SSH path. Do not run `env`, `printenv`, `cat` on environment/credential files, `systemctl show -p Environment`, `caddy adapt` to terminal, or commands that expose command-line secrets.

```bash
# OS, architecture, uptime, resource/disk capacity
hostnamectl
cat /etc/os-release
uptime
nproc
free -h
df -hT / /var /opt

# Listening sockets and service names only
sudo ss -lntup
systemctl list-units --type=service --state=running --no-pager --plain
systemctl list-unit-files --type=service --no-pager --plain | grep -E 'office-attendance|caddy'
systemctl status office-attendance.service caddy.service --no-pager

# Directory names/metadata, not contents or env files
sudo find /var/www -mindepth 1 -maxdepth 2 -type d -printf '%M %u:%g %p\n' 2>/dev/null
sudo stat -c '%A %U:%G %n' /var/www/office-attendance 2>/dev/null

# Caddy version, status and syntax only; do not print Caddyfile
caddy version
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

# Firewall summaries; do not change rules
sudo ufw status verbose
sudo nft list tables

# DNS and HTTPS response metadata for production; no body/cookies
getent ahosts get-attendance.duckdns.org
curl --head --max-time 15 --silent --show-error https://get-attendance.duckdns.org/ | sed -E '/^(Set-Cookie|Authorization|Location):/Id'
curl --output /dev/null --silent --show-error --max-time 10 --write-out 'HTTP %{http_code}; TLS %{ssl_verify_result}; peer %{remote_ip}\n' https://get-attendance.duckdns.org/

# Proposed host only after one is chosen; availability is not implied
getent ahosts <staging-hostname>
curl --head --max-time 15 --silent --show-error https://<staging-hostname>/
```

These checks do not prove certificate renewal or app correctness. Record certificate validity dates using an approved metadata-only certificate tool. For Caddy routes, an authorized operator must review the Caddyfile/import structure locally and report only site hostnames and upstream addresses; do not paste config contents. If validation fails, report the failure category without dumping config. A port scan is only a point-in-time observation; verify immediately before any later approved bind. No VM data was inspected in this preparation, so current resources, ports, routes, directories, firewall and health remain **UNKNOWN**.

## B. Domain, VM and hosting decision

1. Obtain staging hostname availability/control evidence from DNS owner. If considering DuckDNS, confirm chosen name/token control and organizational approval. Do not update DNS in this phase.
2. Prefer separate VM. For same-VM hosting, obtain owner review of capacity, listening ports, inbound 80/443, existing Caddy hostname conflicts, directories, firewall path, backup and blast radius. Current answers are UNKNOWN.
3. Choose staging directory, service name, Unix account and port only after discovery. Proposal examples: `/var/www/office-attendance-staging/`, `office-attendance-staging.service`, `127.0.0.1:4100`. Verify unused and approved. Never use `/var/www/office-attendance/`, `office-attendance.service`, port `4000`, or production routes.
4. DNS, Caddy and firewall changes require a later change plan. Add a distinct host block to the approved proxy, validate, reload by reviewed procedure, verify automatic HTTPS and redirect/headers. No such change is authorized here.

## C. Build artifact and hosting plan

From a reviewed release checkout, inject only staging frontend values at build time:

```bash
npm ci
npm run build
```

`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` must point to staging. Inspect the artifact and source-map policy. Do not include `.env`, function secrets, service-role key, DB credentials, or worker files. `dist/` is static content; serve with a production static server bound only to the verified loopback port behind HTTPS. Do not run Vite dev/preview as the long-running public service. Record checksum/revision. Install to a new staging-specific release directory; do not overwrite an existing path. Use a separately reviewed systemd unit with distinct `User`, `WorkingDirectory`, `ExecStart`, loopback bind, restart policy and journal logs. Confirm uniqueness before installation. No generic deployment script is supplied because host, port, static server and unit details are UNKNOWN.

## D. Hosted Supabase targeting

Follow `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md` for exact v3.5.0 commands. JSONC is supported and every hosted command uses explicit `--remote=<staging-ref>`; no link is required. Verify staging identity and the CLI Target output for every change. No hosted commands were run in this task.

Then follow `STAGING_DATABASE_SETUP.md` for Auth, PostGIS, ordered migrations, executor credentials, RLS and grants. Resolve first-admin design from `STAGING_ADMIN_BOOTSTRAP.md` and direct/pooler compatibility from `STAGING_DATABASE_CONNECTIVITY.md` before function deployment. Do not proceed if Edge DB access is unproven.

## E. Worker setup and activation gate

Follow `STAGING_REPORTING_WORKER.md`. Install into its own path/account with separate credentials and logs. Run manual `--dry-run` only. Do not run `--send`, install/enable recurring timers, or include real recipients until the test mailbox, period and schedule are explicitly approved.

## F. Staging verification

1. Verify DNS to selected staging host and valid HTTPS; HTTP redirects to HTTPS.
2. Confirm built app references staging Supabase only. Confirm production hostname still serves its existing app.
3. Confirm Auth invite/recovery links stay on staging; invite a synthetic employee to controlled inbox.
4. Run `STAGING_VALIDATION_CHECKLIST.md` on Android and iOS.
5. Verify no production project ref, host, key, account, attendance record, recipient or device credential appears in staging.
6. Record version, non-secret host/project IDs, evidence, defects and manager disposition.

## G. Change boundaries

Later deployment must separately authorize DNS, VM provisioning, Caddy, systemd, firewall and Supabase changes. This preparation authorizes none. Do not overwrite config/services, reset/delete databases, stop/restart production, or commit/push in this phase.
