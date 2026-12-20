# Phase 4K.14A — Isolated HTTPS staging architecture

## Status and evidence

This document is a preparation design only. No DNS, VM, Caddy, firewall, Supabase project, production database, or deployed service was queried or changed. Current VM capacity, open ports, existing Caddy routes, host/domain availability, firewall rules, and certificate state are **UNKNOWN**. Use the read-only procedure in `STAGING_DEPLOYMENT_RUNBOOK.md` before choosing a port or installation path.

The repository contains a React/Vite PWA, hosted Supabase Auth/PostgreSQL/PostGIS, two Supabase Edge Functions, ordered SQL migrations, and a Python reporting worker. `supabase/config.jsonc` exists; `supabase/config.toml` does not. `PHASE_4K13A_EXECUTOR_INTEGRATION.md` documents an isolated local CLI procedure using JSONC and `supabase --workdir ... migration up --local`; that does not establish hosted CLI project targeting/deployment behavior. Confirm hosted workflow/version and explicit staging project-ref guard before deployment. Hosted settings can be configured in the staging dashboard meanwhile.

The worktree already contains extensive modified and untracked project work before this phase. The staging deliverables are additive under `deployment/staging/`; preserve all other changes.

## Proposed topology

Preferred: a separate Ubuntu VM, separately administered, for staging static files, Caddy, and (if approved) the reporting worker. This gives the clearest separation from the production VM. Use a dedicated Supabase staging project in a separate organization/project namespace with separate Auth, database, Edge Function secrets, and SMTP identities. Do not fork production data into it. Provide a real staging test set using synthetic names, emails controlled by the test team, and no production attendance/device records.

Alternative, only after discovery and owner review: add a distinct hostname such as `attendance-staging.<approved-domain>` to the existing VM, with a staging-only Caddy site block, isolated app directory, unprivileged static server service, dedicated localhost port, distinct logs and restart policy. Example candidates `/var/www/office-attendance-staging/` and port `4100` are **proposals only**; their existence/free status is UNKNOWN. Do not use `/var/www/office-attendance/`, `office-attendance.service`, port `4000`, or existing production routes. Prefer a static file server bound to `127.0.0.1` behind Caddy; Vite dev/preview servers are not production deployment servers.

DNS provider/domain and an additional DuckDNS hostname are UNKNOWN. DuckDNS is practical only if the organization controls an available hostname/token and accepts its DNS/operational properties; neither availability nor control is established. A hostname may point at the current VM only after owner approval and discovery shows inbound 80/443 routing, no conflict, and capacity. A separate VM is preferred where isolation or production blast radius matters. HTTPS issuance requires public DNS resolving to the chosen host, reachable ACME challenge path (normally 80/443 depending on method), correct Caddy site configuration, and outbound ACME access. Let Caddy renew automatically and monitor expiry. Force HTTP→HTTPS; apply reviewed security headers (at least HSTS only after HTTPS is confirmed, `X-Content-Type-Options`, `Referrer-Policy`, and a restrictive, app-compatible CSP). Never edit Caddy during this preparation.

## Separation boundaries

| Surface | Production | Staging requirement | Status |
|---|---|---|---|
| URL/TLS | `https://get-attendance.duckdns.org` | Newly assigned HTTPS host and separate certificate/site | Host availability UNKNOWN |
| App files/service/port/logs | `/var/www/office-attendance/`, `office-attendance.service`, `127.0.0.1:4000` (provided facts) | Separate directory, service identity/name, verified-free loopback port, logs and restart policy | VM state UNKNOWN |
| Supabase | Existing project, credentials and records | New Supabase project/database, Auth tenant, keys and function secrets | Not created |
| DB execution identities | Production roles/passwords | Independently provision `attendance_executor`, `employee_admin_executor`, `report_worker`; distinct strong passwords | Not provisioned |
| Edge Functions | Production deployments/secrets | Deploy both functions to staging; independently set secrets | Not deployed |
| Worker/mail | Production worker, recipients, mailbox and timers | Separate worker/config/credentials and staging-only recipient identities; no timers until explicit approval | Not deployed |
| People/devices | Production accounts and device credentials | Synthetic/dedicated test users and freshly enrolled staging device(s) | Not created |

No credentials, employee rows, attendance rows, profile details, device registrations, Auth users, or report recipient lists may be copied from production. Use only a staging project's own publishable key in the built frontend. Service-role, DB, SMTP, worker, and deployment credentials remain server-side in their respective secret stores.

## Hostname and WebAuthn binding

Set `APP_ORIGIN` to the exact origin, e.g. `https://attendance-staging.<approved-domain>` (scheme and host only; no path or trailing slash). Set `WEBAUTHN_RP_ID` to exactly the hostname only (no scheme, port, or path). The HTTPS browser origin, function origin allowlist/CORS, and RP ID must agree. Supabase Auth Site URL should be the app origin; allowed redirects should include the exact origin and the required `/reset-password` route (and any explicitly used invite callback route), not broad wildcards.

Choose and stabilize the hostname before enrollment. WebAuthn credentials are scoped to the RP ID; a hostname/RP ID change can make existing enrolled credentials unusable at the new site. Plan a fresh staging enrollment after a hostname change and revoke the old staging device registration through admin workflow. Never reuse production devices/credentials.

## Supabase staging setup summary

Create a new hosted project with separate owner access, region, API URL/keys, database password, backups/retention and billing controls. Never link a production CLI project for staging work. Enable PostGIS; the initial migration creates it as `extensions.postgis`, so verify extension placement and required privileges in staging. Apply all SQL migrations in the exact ordered sequence documented in `STAGING_DATABASE_SETUP.md`, using the reviewed migration mechanism, then run the supplied SQL suite and privilege audit against staging only. Do not weaken RLS, SECURITY DEFINER guards, executor session identity checks, or grants to make a check pass.

Hosted Auth: disable public signup; enable email provider, set email confirmation/password rules deliberately, configure staging Site URL and narrow redirect allowlist, and use a dedicated staging Auth SMTP sender or controlled test inbox. Set invitation and recovery templates/links for staging. Edge Function `employee-admin` handles invitation/action notifications using its own `ATTENDANCE_SMTP_*` configuration; Auth email transport and function notification transport are separate concerns. Initially leave optional notifications unconfigured or route them only to a controlled test mailbox.

Set unique random passwords for the three DB executor roles out of band, matching each Edge Function's own dedicated variables; `report_worker` uses its separate worker DB URL. The migrations intentionally create restricted identities and narrow RPC grants. Verify effective privileges using `supabase/snippets/phase_4k8_executor_privilege_audit.sql` and the tests. Do not give executors table grants or use postgres/service-role credentials in the worker.

## Reporting isolation

Deploy a separately configured worker pointed only at staging DB `report_worker`. Start in manual dry-run mode. Its SQL queue determines the actual recipients; there is no arbitrary To override. Ensure the staging DB has only dedicated synthetic accounts and its designated active admin is a controlled mailbox. Verify recipient eligibility and queue contents through an authorized, privacy-safe review before any `--send`. Use a staging-only SMTP mailbox/credentials and staging-only recipient. Do not send to real employees. Do not install or enable weekly/monthly/recovery timers until owner approval identifies the test recipient, schedule, and catch-up behavior. Keep the worker systemd unit, credentials, logs, and timers separate from production.

## Runtime and security notes

Frontend needs only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at build time. Frontend source derives password-recovery callback from `window.location.origin`; it has no other runtime server secret. The service worker caches the app shell. HTTPS is required for mobile GPS and WebAuthn. Supabase database RPC validates geofence and active profile; the device-security function validates WebAuthn then calls the narrow DB commit RPC as `attendance_executor`. Employee admin operations use `employee_admin_executor` for scoped profile API plus separately required server-side Supabase service key actions. Keep all keys out of `VITE_*`.

External runtime dependencies include Supabase Auth/API/Edge Functions/PostgreSQL, PostGIS, HTTPS/DNS/ACME, browser WebAuthn platform authenticator, browser geolocation/GPS, OpenStreetMap tiles (Leaflet map), and optional Auth SMTP, Edge Function SMTP and worker Gmail Workspace SMTP. Mobile OS/browser/WebAuthn compatibility is not verified here.

## Prerequisites / open decisions

- Assigned/available staging domain and DNS owner; whether DuckDNS is acceptable.
- Separate VM versus reviewed same-VM hosting; if same VM, verified host resources, ports, route and capacity.
- Supabase staging project owner, region, budget/retention/backups, DB migration operator.
- Stable hostname before WebAuthn enrollment.
- Dedicated admin/employee test addresses and controlled mailboxes; no real recipients.
- Auth email delivery choice; separate optional function SMTP and worker SMTP approval.
- Staging worker recipient and schedule approval before enabling any recurring delivery.
- Review/approve and test the one-time admin bootstrap audit migration/procedure before creating staging profiles.
- Validate whether hosted Edge Functions can use current direct DB endpoint under staging IPv6/network settings; current code does not accept the recommended transaction-pooler URL.
- Hosted Supabase CLI targeting/config procedure is documented in `STAGING_HOSTED_SUPABASE_DEPLOYMENT.md` and uses explicit staging refs.
- Mobile phone/browser matrix and manager availability for enrollment and acceptance.

## Phase 4K.14A preparation status

**PREPARATION DOCUMENTS UPDATED — HOSTED STAGING BLOCKED**

The repository includes the audited first-admin migration and guarded one-time SQL, explicit hosted CLI targeting commands, and the manager phone checklist. Bootstrap security tests, the full SQL suite, both local Edge executor paths, and the worker's local dry-run/fake-SMTP flow passed on disposable projects. Hosted direct TLS/network acceptance, pooler compatibility, staging infrastructure, and physical-phone tests remain open. No hosted project or production resource was accessed. See `MANAGER_PHONE_DEMONSTRATION_READINESS.md`; the application has no staging URL until the listed inputs and deployment authorization are supplied.
