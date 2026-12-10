-- Give the device-security Edge Function its own direct-Postgres identity.
-- Password material is provisioned out of band and is never stored in a migration.
create role attendance_executor
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant connect on database postgres to attendance_executor;
grant usage on schema public to attendance_executor;

-- The trusted Edge Function calls only this allowlist. SECURITY DEFINER owners
-- retain the table rights needed internally; this login receives no table or
-- sequence grants of its own.
revoke all on all tables in schema public from attendance_executor;
revoke all on all sequences in schema public from attendance_executor;

revoke execute on function public.device_server_profile(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_issue_challenge(uuid,text,public.attendance_action) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_registration_challenge(uuid,uuid) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_attendance_challenge(uuid,uuid) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_credential(uuid,uuid) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_audit(uuid,text,text) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_fail_challenge(uuid,uuid,text) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_store_registration(uuid,uuid,jsonb,text) from public, anon, authenticated, service_role;
revoke execute on function public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint) from public, anon, authenticated, service_role;

grant execute on function public.device_server_profile(uuid) to attendance_executor;
grant execute on function public.device_server_issue_challenge(uuid,text,public.attendance_action) to attendance_executor;
grant execute on function public.device_server_registration_challenge(uuid,uuid) to attendance_executor;
grant execute on function public.device_server_attendance_challenge(uuid,uuid) to attendance_executor;
grant execute on function public.device_server_credential(uuid,uuid) to attendance_executor;
grant execute on function public.device_server_audit(uuid,text,text) to attendance_executor;
grant execute on function public.device_server_fail_challenge(uuid,uuid,text) to attendance_executor;
grant execute on function public.device_server_store_registration(uuid,uuid,jsonb,text) to attendance_executor;
grant execute on function public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint) to attendance_executor;

-- Neither the Edge executor nor the built-in service role needs table-level
-- access to these attendance security resources. Preserve all other grants.
revoke all privileges on table public.profiles, public.attendance_sessions, public.office_geofences
  from service_role, attendance_executor;
revoke execute on function public.record_attendance(public.attendance_action,double precision,double precision,double precision,timestamptz)
  from service_role;

comment on role attendance_executor is
  'Dedicated direct-Postgres identity for device-security Edge Function; only approved SECURITY DEFINER RPCs.';
