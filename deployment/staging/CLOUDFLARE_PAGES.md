# Staging frontend on Cloudflare Pages

This configures a **new, separate Cloudflare Pages project** for staging. It does not change the production host or the Vite production build configuration. No Cloudflare project has been created and no deployment has been run.

## Pages project settings

Create a new Pages project connected to `Rithesh101/GET_attendance_app`. After the release branch is reviewed, committed, and pushed in a separately authorized phase, set that release branch as this Pages project's production branch:

```text
Project name: office-attendance-staging-<choose-a-unique-name>
Production branch: codex/staging-release-2026-12-10
Root directory: /
Build command: npm run build:staging
Build output directory: dist
```

The checked-in `package-lock.json` supports Cloudflare's normal npm dependency installation (`npm ci`). The Vite build reads its Supabase values at build time, so no application or Vite configuration change is needed to point this separate Pages project at staging.

## Staging variables

In the **new Pages project's** Settings → Variables and Secrets, set these for its Production environment:

```text
VITE_SUPABASE_URL=https://irsmmxgwzvoxlsmolhjk.supabase.co
VITE_SUPABASE_ANON_KEY=<staging publishable/anon key entered directly in Cloudflare>
```

Do not copy either value from the production deployment. The publishable key is intended for the browser; never put a service-role key or database credential in a `VITE_*` variable. If Preview deployments are enabled, either leave these variables unset there or set the same staging-only values deliberately. Do not configure production credentials for previews.

## Hostname and authentication

The final hostname has not been selected. Until then, use this placeholder in planning only:

```text
https://<cloudflare-pages-project>.pages.dev
```

After Cloudflare creates the project, choose its stable production Pages hostname or an approved custom domain **before** configuring Supabase Auth redirects or enrolling WebAuthn devices. Until then, use this placeholder only:

```text
Auth Site URL: https://<selected-staging-host>
Allowed redirects:
  https://<selected-staging-host>/
  https://<selected-staging-host>/reset-password
  https://<selected-staging-host>/email-updated
  https://<selected-staging-host>/welcome
APP_ORIGIN: https://<selected-staging-host>
WEBAUTHN_RP_ID: <selected-staging-hostname>
```

Set the staging Auth Site URL and allowlist to that final origin and these callback paths only; do not copy a production origin or use a wildcard. Set Edge Function `APP_ORIGIN` to the exact origin (scheme and hostname, no path) and `WEBAUTHN_RP_ID` to its hostname only. Changing hostname later requires updating those settings and re-enrolling staging devices.

The staging build enforces the staging Supabase URL and a non-empty publishable/anon key at build time. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` only in this Pages project's Production environment, then run `npm run build:staging`; ordinary `npm run build` and local development remain available for their existing uses. The staging command uses Vite's `staging` mode so production-specific `.env.production` settings cannot override the target.

The app's Vite config contains a dev-server `allowedHosts` setting; it does not select the build target or inject Supabase configuration. Vite injects the two `VITE_*` variables into the build produced by this Pages project. The repo has a root `index.html` and no root `404.html`, so Cloudflare Pages' default SPA fallback serves that entry point for client-side routes.

## Release gates before first Pages deployment

- Confirm the deployed commit includes the reviewed local implementation from the staging release branch, not the outdated `main` branch.
- Confirm the Pages project is separate from any production project and that its production branch is the staging release branch.
- Verify the exact staging Supabase URL and public key are set only in this Pages project's Production variables.
- Choose and verify the final HTTPS hostname, then configure Auth Site URL/redirects and Edge `APP_ORIGIN`/`WEBAUTHN_RP_ID` consistently.
- Inspect build logs and the generated frontend artifact for production project references before sharing the staging URL.

## Expected project values

```text
Cloudflare Pages project: office-attendance-staging-<choose-a-unique-name>
Application origin: https://<cloudflare-pages-project>.pages.dev
Supabase project ref: irsmmxgwzvoxlsmolhjk
```

Values in angle brackets are placeholders and must be replaced by the operator after selecting a Pages project name and final hostname.
