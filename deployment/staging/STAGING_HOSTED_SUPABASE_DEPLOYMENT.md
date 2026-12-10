# Hosted Supabase CLI targeting — explicit staging only

This is the proposed operator workflow. It was not run against any hosted project. Never run `supabase link` for this workflow, never omit `--remote` on a hosted action, and never use `db reset`.

## What was verified

- Global `supabase` is not on PATH. The repository's locked local dependency is Supabase CLI **3.5.0** (`supabase@3.5.0` in `package-lock.json`; `npm ls` showed it installed).
- `supabase/config.jsonc` is valid JSONC. Local CLI validation returned valid/complete with no errors. Supabase CLI 3.1+ reads JSONC; 3.5.0 supports it. The repo's `project_id` (`office-attendance-pwa`) selects/labels the local stack; it is not a hosted project ref.
- Installed CLI help confirms v3 uses `--remote=<ref>` for `db push`, `migration list`, `functions deploy/list`, and `secrets set/list`. Omitting it can select local or a linked project depending on command. Explicit `--remote=<staging-ref>` removes that ambiguity. Hosted commands display a `Target:` line and request confirmation; keep the interactive no-by-default confirmation.
- Do not use deprecated `--project-ref` or any bare `--remote` (which means linked project). No `supabase link` is required.

Official references: [CLI config formats](https://supabase.com/docs/guides/local-development/cli/config-formats), [local and hosted project targeting](https://supabase.com/docs/guides/local-development/local-and-hosted-projects), [CLI reference](https://supabase.com/docs/reference/cli/supabase-db-remote), [Edge Function deployment](https://supabase.com/docs/guides/functions/deploy), [secrets management](https://supabase.com/docs/guides/local-development/managing-config).

## 1. Establish local command and staging ref

Run in PowerShell from the repository root. Use the lockfile-installed CLI and explicit workdir:

```powershell
$cli = (Resolve-Path '.\node_modules\.bin\supabase.cmd').Path
& $cli --version
& $cli config validate --workdir (Get-Location).Path
& $cli projects list
$stagingRef = Read-Host 'Enter the approved staging project ref'
if ($stagingRef -cnotmatch '^[a-z0-9]{20}$') { throw 'Ref must be 20 lowercase letters/digits.' }
```

`projects list` is account-wide read-only metadata. Compare the exact ref, project name, organization, and staging label in that output with the separately approved staging inventory and Dashboard URL (`/dashboard/project/<ref>`). A valid-looking ref is not proof it is staging. If the CLI version, account, project identity, or owner is ambiguous, stop. Keep the ref in a local variable; it is not a secret.

For every command below, retain `--workdir (Get-Location).Path` and pass `--remote=$stagingRef`. Review the CLI's `Target:` line against the approved staging ref before confirming a change. If name/ref differs or is absent, decline and stop. No command below uses the current linked project.

## 2. Read-only migration preflight

```powershell
& $cli migration list --remote=$stagingRef --workdir (Get-Location).Path
```

Review local and remote histories. Stop on unknown/missing/extra versions or a non-empty staging database that is not an expected fresh project; do not use `migration repair`, `--include-all`, or `db reset` to force alignment. For an approved empty staging project, preview pending migrations:

```powershell
& $cli db push --dry-run --skip-vault --remote=$stagingRef --workdir (Get-Location).Path
```

This preview is read-only. Verify target line and the exact ordered migration list. `--skip-vault` prevents this operation from applying Vault config values before SQL. Do not continue if any non-migration seed/role/vault action appears or if the output is not the reviewed staging plan.

## 3. Apply migrations (later deployment phase only)

Only after migration review, database-owner approval, and change window:

```powershell
& $cli db push --skip-vault --remote=$stagingRef --workdir (Get-Location).Path
```

The CLI will show its resolved target and proposed migrations and ask for interactive confirmation (defaults to No). Confirm only when the ref and pending migration list match the reviewed plan. If asked for the DB password, enter it at the hidden interactive prompt; do not pass it through `--password`/`-p`, shell command, URL argument, or history. If this CLI invocation does not provide a protected prompt, stop and use the approved secure database operator route. Do not add `--yes`.

After successful completion, verify the history again:

```powershell
& $cli migration list --remote=$stagingRef --workdir (Get-Location).Path
```

This task did not run these remote operations.

## 4. Stage Edge Function secrets without printing values

Preferred for a small manual setup: in the staging project's Dashboard, open Edge Function secrets, set only the staging names, and enter values in the secret fields. Do not export/display values; verify names exist and project ref is staging.

CLI alternative: create a short-lived secrets env file in an approved secret manager or protected location **outside the repository**, restrict its ACL to the operator, include only the necessary `NAME=value` entries, and do not view/cat it or attach it to tickets. Then:

```powershell
$secretFile = Read-Host 'Path to protected, untracked staging Edge Function secrets env file'
if (-not (Test-Path -LiteralPath $secretFile -PathType Leaf)) { throw 'Secrets file missing.' }
& $cli secrets set --env-file $secretFile --remote=$stagingRef --workdir (Get-Location).Path
```

This avoids values in command arguments/history. Never use `--debug`, shell tracing, `Get-Content`, transcript capture, or output redirection of secret contents. Do not put the file under the repo, including ignored `.env` paths. The CLI may report secret names; review output before sharing. Remove/revoke the temporary file per the secret-store's approved procedure after successful set. The environment file must contain staging-only values for `APP_ORIGIN`, `WEBAUTHN_RP_ID`, executor login/passwords, DB URL, and runtime Supabase secrets as applicable. No production values.

## 5. Deploy functions separately, retain JWT checks

Deploy only the two named functions, never all functions by omission and never with `--prune` or `--no-verify-jwt`:

```powershell
& $cli functions deploy employee-admin --remote=$stagingRef --workdir (Get-Location).Path
& $cli functions deploy device-security --remote=$stagingRef --workdir (Get-Location).Path
```

For each function, review the displayed `Target:` project ref and confirmation. Confirm only for the verified staging ref. Keep default JWT verification from `supabase/config.jsonc` (`verify_jwt: true`). These commands were not run.

## 6. Verify metadata (read-only)

```powershell
& $cli functions list --remote=$stagingRef --workdir (Get-Location).Path
& $cli secrets list --remote=$stagingRef --workdir (Get-Location).Path
& $cli migration list --remote=$stagingRef --workdir (Get-Location).Path
```

`functions list` should show the two expected names with deployment/version/update metadata. `secrets list` should show expected secret **names only**, never values; compare against the inventory. Migration list must show all reviewed migrations applied. Also verify the Dashboard's staging project ref and test each function health/auth behavior without exposing keys. Capture ref, function names/version/update timestamps, migration versions and secret names; redact tokens and values. CLI metadata verifies deployment existence, not runtime correctness.

## If CLI targeting is unavailable

Supabase Dashboard SQL Editor is an explicit project context: first open the staging Dashboard URL and confirm its project ref, then apply individually reviewed migration SQL files in order only under a separately approved deployment. Track migration history manually only through the supported migration mechanism; do not improvise schema-history inserts. Dashboard Edge Function deployment supports selecting a function in the project context; verify project ref in the Dashboard before deploy. Dashboard Edge Function secret settings accept secret values without command-line/history exposure. If the hosted project is not selectable or its identity cannot be proved, stop rather than use an ambiguous linked CLI target. These alternatives were not used in this task.
