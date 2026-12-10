-- Reporting API roles and RLS context. Existing punch functions and policies
-- are left in place; report_api_owner receives only narrow column privileges.
do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'report_api_owner') then
    create role report_api_owner nologin nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'report_worker') then
    -- Provision a password through the approved local/production secret
    -- channel after deployment; never embed a worker password in migrations.
    create role report_worker login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 2;
  end if;
end
$roles$;

-- Supabase migrations run as postgres; membership is needed to assign ownership.
grant report_api_owner to postgres;
grant report_worker to postgres with set true;

create schema if not exists reporting_private authorization report_api_owner;
revoke all on schema reporting_private from public, anon, authenticated;
grant usage on schema reporting_private to report_worker, report_api_owner;
grant usage on schema public, extensions to report_api_owner;
grant usage on type public.app_role to report_api_owner;

grant select (id, full_name, email, role, is_active)
  on public.profiles to report_api_owner;
grant update (email) on public.profiles to report_api_owner;
grant select (id, employee_id, punch_in_at, punch_out_at)
  on public.attendance_sessions to report_api_owner;

create policy reporting_api_profile_context_read
on public.profiles for select to report_api_owner
using (
  id::text = nullif(current_setting('reporting_private.profile_id', true), '')
  or current_setting('reporting_private.team_mode', true) = 'on'
);

create policy reporting_api_session_context_read
on public.attendance_sessions for select to report_api_owner
using (
  employee_id::text = nullif(current_setting('reporting_private.profile_id', true), '')
  or current_setting('reporting_private.team_mode', true) = 'on'
);

create policy reporting_api_profile_email_update
on public.profiles for update to report_api_owner
using (id::text = nullif(current_setting('reporting_private.profile_id', true), ''))
with check (id::text = nullif(current_setting('reporting_private.profile_id', true), ''));

