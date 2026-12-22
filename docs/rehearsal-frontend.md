# Isolated rehearsal frontend

This frontend build targets only the migration-rehearsal Supabase project:
`https://fntvrfaqxmangctugzhi.supabase.co`.

It does not change the existing staging or production build configuration.

## Cloudflare Pages project

Create a separate Cloudflare Pages project connected to this repository and the controlled-enrollment branch:

`codex/device-security-controlled-enrollment-2026-12-21`

Use these build settings:

- Framework preset: Vite (or None)
- Build command: `npm run build:rehearsal`
- Build output directory: `dist`
- Root directory: repository root

Set these variables for the Preview and Production environments of this separate rehearsal Pages project:

- `VITE_SUPABASE_URL=https://fntvrfaqxmangctugzhi.supabase.co`
- `VITE_SUPABASE_ANON_KEY=<rehearsal project's publishable/anon key>`
- `VITE_DEVICE_SECURITY_MODE=enrollment`

Use only the rehearsal project's publishable/anon key. Never set a service-role/secret key in a `VITE_*` variable because Vite exposes these values to browser code.

## Local rehearsal build

Copy `env.rehearsal.example` to `.env.rehearsal`, replace the placeholder with the rehearsal publishable/anon key, then run:

```sh
npm run build:rehearsal
```

The build guard rejects staging/production Supabase URLs, missing keys, secret keys, and any device-security mode other than `enrollment`.

## Safety

- Keep this Pages project separate from the existing `get-attendance-app` staging Pages project.
- Do not change the existing staging project's environment variables or build command.
- Do not use the production Supabase URL or any service-role key in frontend settings.
- The rehearsal build uses enrollment mode, not enforced mode. The final enforcement migration remains out of scope until enrollment exit criteria and real-device tests pass.
- A successful build is not proof that SMTP, WebAuthn, or attendance flows work; those require live integration tests.
