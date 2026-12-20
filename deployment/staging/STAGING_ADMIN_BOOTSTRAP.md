# First staging administrator bootstrap

**Implemented for review; tested only on a disposable local Supabase stack. Not run on hosted staging.** The migration is `supabase/migrations/20261210120000_employee_admin_bootstrap_audit.sql`; the guarded one-time transaction template is `deployment/staging/sql/bootstrap_first_admin.sql`.

## What exists and why it cannot bootstrap

- `supabase/migrations/001_initial.sql` creates `profiles` and initially grants authenticated profile DML.
- `20261209010000_self_service_profile_fields.sql` removes authenticated ability to change `role`/`is_active` and limits self-service changes to name/department.
- `20261209020000_employee_administration.sql` adds invitation and append-only employee administration audit tables plus admin-only role/activation RPCs. Those RPCs require a current active admin and enforce last-admin protections.
- `20261209060000_employee_admin_scoped_profile_api.sql` creates the `employee_admin_executor` login and a SECURITY DEFINER profile API. The API checks `session_user='employee_admin_executor'`, verifies the Auth actor, and only permits employee invitation acceptance/profile operations. The invitation path creates/activates an `employee` profile; it expressly cannot create an admin.
- `20261209110000_profile_write_privilege_hardening.sql` revokes direct profile INSERT/DELETE from browser roles. The scoped profile API is not executable by browser roles or `service_role`; its execute grant is only to `employee_admin_executor`.
- `employee-admin` invitations require an already active administrator. Role change/activation RPCs also require an active administrator. Thus no app/API route can create the first admin without adding an intentionally restricted bootstrap path.
- `README.md` still documents dashboard Auth user creation followed by direct `INSERT INTO public.profiles`. That predates the privilege hardening and is not an acceptable current procedure. The integration guide's `SET SESSION AUTHORIZATION` discussion is test-fixture only and is not a production bootstrap mechanism.

Do not grant a role, add a default profile trigger, use `service_role`, or temporarily grant profile DML to `authenticated`, `employee_admin_executor`, or `service_role`.

## Proposed controlled procedure

Use a real, verified Auth user and a one-time database-owner transaction. The procedure does not add an app/API bypass or persistent callable function. The one small additive migration creates a private audit table; the actual bootstrap is an explicit, guarded SQL transaction executed as the staging project database owner after design approval.

### A. Additive audit migration

Add a migration after current head to:

1. Create schema `employee_admin_private` if absent, owned by the database owner, and revoke schema access from `PUBLIC`, `anon`, `authenticated`, `service_role`, and all executor logins.
2. Create `employee_admin_private.staging_admin_bootstrap_audit` with one-row/singleton protection and columns for target Auth UUID, resulting profile UUID, verified email, DB `session_user`, `current_user`, an operator-supplied change/ticket reference, and timestamp. Constrain its event kind to `initial_admin_created`; add a unique constraint preventing a second bootstrap record. Enable RLS and revoke all table privileges from API/browser roles and all executors. The table is not in exposed API schemas.
3. Create no function, trigger, default role grant, or lasting execute permission. Only the staging DB owner writes this audit row as part of the same transaction as profile creation.

The migration adds one RLS-enabled singleton audit ledger under a private, non-API schema. It adds no function, trigger, app/API grant, executor membership, or profile policy. The existing privilege audit and automated assertions should be run before and after hosted application; compare executor grants, SECURITY DEFINER owners, function ACLs, and all `session_user` guards.

### B. Create and verify the Auth identity

1. In the **staging project's** Auth Users dashboard, invite the designated manager's dedicated staging admin address. Do not create this identity in production, copy an existing Auth user, or use an employee-admin app invitation (there is no admin to authorize it).
2. The user follows the staging invitation link, sets their own password, and completes email verification. Use the approved Auth SMTP/test mailbox. Confirm the final callback stays on the staging HTTPS origin.
3. Record the Auth user UUID from the staging dashboard. Verify its email is the designated staging address and `email_confirmed_at` is set. Do not record a password, token, or invitation token.

### C. Preflight as DB owner

Use the staging SQL Editor or an approved TLS PostgreSQL session. Before changes, verify both SQL identity values are exactly the expected staging database owner (normally `postgres`):

```sql
select current_user, session_user;
```

If either is not the expected owner, stop. Then verify the selected Auth row by UUID, with a confirmed email, and verify that **no profile exists yet** and the new bootstrap audit table has no row. If the staging project already has profiles, an admin, or an audit row, stop and use its existing audited admin recovery process; do not run bootstrap SQL against a non-empty project.

### D. One-shot transaction

Make a reviewed working copy of `deployment/staging/sql/bootstrap_first_admin.sql`, replace all five placeholders, and run it as a file in the staging SQL session only after identity preflight. The script requires `session_user=current_user='postgres'`, a confirmed Auth UUID whose normalized email matches the supplied value, zero existing profiles, and an empty bootstrap audit ledger. It inserts exactly one active `admin` profile with `id=auth.users.id`, then records the owner DB identities, Auth/profile UUID, email and change reference in the private ledger in the same transaction. Any error aborts both writes. It uses no upsert or conflict-ignore behavior. A rerun after success fails safely because the profile and ledger are no longer empty.

This owner-run SQL is a controlled, audited one-time provisioning transaction, not the obsolete unaudited dashboard `INSERT` instructions and not a runtime privilege grant. The actual reviewed SQL should use a single transaction/DO block, fixed role `admin`, `is_active=true`, and normalized Auth email sourced from `auth.users` rather than trusting a typed email. Keep the database audit identity distinct from the application actor; do not fabricate an `employee_admin_audit.actor_profile_id` event that implies the new admin initiated their own creation.

### E. Verify and close

1. Read back `profiles` joined to `auth.users` by UUID; verify UUID equality, exact verified staging email, role `admin`, active `true`.
2. Read the private bootstrap audit row; verify the target UUID, owner database session/user, change reference and timestamp. Keep a redacted evidence record (UUID/ref and result only; no credential values).
3. Run `supabase/snippets/phase_4k8_executor_privilege_audit.sql` read-only. Confirm `employee_admin_executor`, `attendance_executor`, and `report_worker` remain least-privilege; the new audit schema/table is inaccessible to them, `service_role`, `authenticated`, `anon`, and PUBLIC. Existing profile direct-write revokes, scoped API grant, SECURITY DEFINER properties, and every `session_user` check must match pre-bootstrap state.
4. Sign in to the staging app as this admin and confirm the DB-backed actor check works. Use the app to invite a second synthetic employee; this tests the normal audited route. The initial bootstrap remains visible in the private operator audit; subsequent admin changes use `employee_admin_audit` and existing workflow.

## Repeat safety and recovery

The hard preconditions are zero existing profiles and an empty singleton audit ledger. Successful creation makes both false. Rerun therefore raises and writes nothing. A partial state should be impossible because profile and audit writes share one transaction. If a partial state is discovered, stop and investigate manually; do not delete rows or rerun with conflict suppression. Do not expose the private audit table through PostgREST. For any future admin recovery, use existing audited administrator workflows or a separately reviewed break-glass procedure; this initial bootstrap is not a general recovery function.

## Implementation choices and remaining hosted checks

- The implemented path is the owner-run one-time transaction. It creates no callable bootstrap function and adds no application/executor grants.
- The audit schema/table are owned by `postgres`, outside exposed API schemas, RLS-enabled, singleton-constrained, and inaccessible to the tested browser, service, and executor roles.
- Disposable PostgreSQL tests passed the owner identity, transaction atomicity, repeat safety, Auth/profile linkage, and privilege boundaries described above.
- The staging Auth invitation/confirmation settings and the hosted SQL Editor's actual `current_user`/`session_user` must still be verified on the selected staging project before execution.

## Disposable validation performed

- Applied all 31 migrations, including `20261210120000`, on a newly created local Supabase project with its own project ID, ports and database volume. The 11-file SQL suite passed all 217 assertions.
- A synthetic, email-confirmed user was created through local Supabase Auth. Wrong email and real `employee_admin_executor` login both failed without writes. A preexisting profile and a preexisting audit row each blocked setup. A forced audit insert failure rolled back the profile insert. The owner path then created exactly one active admin profile linked to the Auth UUID and one private audit entry; repeat execution failed without changing either row.
- Read-only checks confirmed the private audit schema/table stayed inaccessible to `anon`, `authenticated`, `service_role`, `employee_admin_executor`, `attendance_executor`, and `report_worker`. The existing scoped profile API remained executable only by `employee_admin_executor` among the checked browser/service roles.
- The device-security Edge/WebAuthn integration passed 55 assertions and the employee-admin local Auth/list flow succeeded through the restricted profile API. These are local-runtime results; the local database had SSL disabled and they do not prove hosted TLS or network reachability.
- Both disposable stacks, volumes, generated local credentials and temporary files were removed. No hosted or pre-existing local project was modified.

## Review status

The one-time bootstrap design and artifacts passed their disposable security tests and are ready for review. Hosted execution remains blocked until the staging project identity, confirmed manager Auth identity, hosted connectivity and deployment authorization are verified.
