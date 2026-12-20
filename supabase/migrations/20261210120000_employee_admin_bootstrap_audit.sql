-- Private, append-only evidence for the one-time initial administrator setup.
-- No application callable bootstrap function or executor grant is introduced.
create schema employee_admin_private authorization postgres;

revoke all on schema employee_admin_private
  from public, anon, authenticated, service_role,
       employee_admin_executor, attendance_executor, report_worker,
       report_api_owner, attendance_admin_api_owner;

create table employee_admin_private.staging_admin_bootstrap_audit (
  singleton boolean primary key default true check (singleton is true),
  event_type text not null default 'initial_admin_created'
    check (event_type = 'initial_admin_created'),
  auth_user_id uuid not null unique references auth.users(id) on delete restrict,
  profile_id uuid not null unique references public.profiles(id) on delete restrict,
  normalized_email text not null
    check (normalized_email <> '' and normalized_email = lower(btrim(normalized_email))),
  actor_session_user name not null check (actor_session_user <> ''),
  actor_current_user name not null check (actor_current_user <> ''),
  change_reference text not null
    check (length(btrim(change_reference)) between 1 and 200),
  created_at timestamptz not null default clock_timestamp()
);

alter table employee_admin_private.staging_admin_bootstrap_audit enable row level security;
revoke all on employee_admin_private.staging_admin_bootstrap_audit
  from public, anon, authenticated, service_role,
       employee_admin_executor, attendance_executor, report_worker,
       report_api_owner, attendance_admin_api_owner;

comment on schema employee_admin_private is
  'Non-API private evidence for controlled initial administrator provisioning.';
comment on table employee_admin_private.staging_admin_bootstrap_audit is
  'Singleton audit ledger for the staging first-admin transaction; no application role has access.';
