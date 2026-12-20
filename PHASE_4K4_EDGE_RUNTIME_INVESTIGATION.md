# Phase 4K.4 Edge Runtime Exit Code 255 Investigation

## Finding

The reported Edge Runtime exit code 255 was not reproduced. At the start of Phase 4K.5, Docker Desktop's Linux engine was running, but the full-stack `supabase_edge_runtime_office-attendance-pwa` container had exited with code 15 (not 255); the unrelated Vector container was restarting. The host account belongs to `docker-users`, but Docker named-pipe access required an elevated local command. Supabase CLI 3.5.0 also initially failed while writing telemetry state; `SUPABASE_TELEMETRY_DISABLED=1` allowed the repository-local CLI to run. No Docker permissions were changed, and no container, image, volume, or database was reset or pruned.

During Phase 4K.5, `supabase functions serve employee-admin` started successfully against the existing local stack and reported Edge Runtime 1.80.0 (compatible with Deno 2.1.4). This verifies the local function-serving path can start. It does not explain why the full-stack runtime container exited 15 or establish the cause of the earlier reported code 255.

## Read-only and controlled checks

- Inspected local Docker container state and Supabase migration history. The primary local database and its pre-existing backup were preserved.
- Applied only unapplied local migrations after previewing the migration plan. No reset was used.
- Ran the new admin workflow SQL test in a transactionally isolated fixture; it passed 13 assertions.
- Started the local Functions serve process for loading the implementation. No hosted project was targeted.

## Follow-up evidence needed

To identify the full-stack exit cause, capture the Edge Runtime container logs, Docker events around the exit, the exact `supabase start` / `functions serve` command, and sanitized CLI output from the affected host. Do not include environment values or secrets. Compare one controlled start using the existing configuration; do not change unrelated services or volumes. Only evaluate a temporary runtime policy change if logs implicate that policy.

## Status

**PARTIALLY VERIFIED** — the local function-serving path starts, while the earlier full-stack container exit remains unexplained. No production change was made.
