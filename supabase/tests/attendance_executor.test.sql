begin;
select plan(31);

select ok(not (select rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls or rolinherit
  from pg_roles where rolname='attendance_executor'),
  'attendance executor is non-superuser, no bypass, no admin powers, and no inherited roles');
select ok((select rolcanlogin from pg_roles where rolname='attendance_executor'),
  'attendance executor is a dedicated database login');
select ok(not pg_has_role('attendance_executor','service_role','MEMBER'),
  'attendance executor is not a member of service_role');
select ok(not pg_has_role('attendance_executor','report_worker','MEMBER'),
  'attendance executor is not a member of report_worker');
select ok(has_schema_privilege('attendance_executor','public','usage'),
  'attendance executor can resolve approved public RPCs');
select ok(not has_schema_privilege('attendance_executor','device_private','usage'),
  'attendance executor cannot enter the private device schema');
select ok(not has_schema_privilege('attendance_executor','reporting_private','usage'),
  'attendance executor cannot enter the reporting schema');

select ok(not exists(select 1 from information_schema.table_privileges where grantee='attendance_executor' and table_schema='public' and table_name='profiles'),
  'attendance executor has no direct profile access');
select ok(not exists(select 1 from information_schema.table_privileges where grantee='attendance_executor' and table_schema='public' and table_name='attendance_sessions'),
  'attendance executor has no direct attendance access');
select ok(not exists(select 1 from information_schema.table_privileges where grantee='attendance_executor' and table_schema='public' and table_name='office_geofences'),
  'attendance executor has no direct geofence access');
select ok(not has_table_privilege('attendance_executor','device_private.employee_devices','select,insert,update,delete'),
  'attendance executor has no direct device table access');
select ok(not has_table_privilege('attendance_executor','reporting_private.report_deliveries','select,insert,update,delete'),
  'attendance executor has no direct reporting ledger access');

select ok(has_function_privilege('attendance_executor','public.device_server_profile(uuid)','execute'),
  'attendance executor can check the signed-in employee profile');
select ok(has_function_privilege('attendance_executor','public.device_server_issue_challenge(uuid,text,public.attendance_action)','execute'),
  'attendance executor can issue bound challenges');
select ok(has_function_privilege('attendance_executor','public.device_server_store_registration(uuid,uuid,jsonb,text)','execute'),
  'attendance executor can store verified pending registration');
select ok(has_function_privilege('attendance_executor','public.device_server_registration_challenge(uuid,uuid)','execute'),
  'attendance executor can read its registration challenge');
select ok(has_function_privilege('attendance_executor','public.device_server_attendance_challenge(uuid,uuid)','execute'),
  'attendance executor can read its attendance challenge');
select ok(has_function_privilege('attendance_executor','public.device_server_credential(uuid,uuid)','execute'),
  'attendance executor can retrieve the challenge-bound public credential');
select ok(has_function_privilege('attendance_executor','public.device_server_audit(uuid,text,text)','execute'),
  'attendance executor can append security audit events');
select ok(has_function_privilege('attendance_executor','public.device_server_fail_challenge(uuid,uuid,text)','execute'),
  'attendance executor can consume a failed challenge');
select ok(has_function_privilege('attendance_executor','public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint)','execute'),
  'attendance executor can commit verified attendance');
select ok(not has_function_privilege('attendance_executor','public.manage_employee_device(uuid,text,text)','execute'),
  'attendance executor cannot approve, reject, or revoke devices');
select ok(not has_function_privilege('attendance_executor','public.record_attendance(public.attendance_action,double precision,double precision,double precision,timestamptz)','execute'),
  'attendance executor cannot call the legacy attendance writer');
select ok(not has_function_privilege('attendance_executor','reporting_private.claim_next_delivery(integer)','execute'),
  'attendance executor cannot claim reporting work');
select ok(not has_function_privilege('attendance_executor','reporting_private.fetch_claimed_employee_rows(uuid,uuid)','execute'),
  'attendance executor cannot retrieve reporting data');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and has_function_privilege('attendance_executor',p.oid,'execute') and p.oid not in (
  'public.device_server_profile(uuid)'::regprocedure,
  'public.device_server_issue_challenge(uuid,text,public.attendance_action)'::regprocedure,
  'public.device_server_registration_challenge(uuid,uuid)'::regprocedure,
  'public.device_server_attendance_challenge(uuid,uuid)'::regprocedure,
  'public.device_server_credential(uuid,uuid)'::regprocedure,
  'public.device_server_audit(uuid,text,text)'::regprocedure,
  'public.device_server_fail_challenge(uuid,uuid,text)'::regprocedure,
  'public.device_server_store_registration(uuid,uuid,jsonb,text)'::regprocedure,
  'public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamp with time zone,bigint)'::regprocedure
)), 'attendance executor can execute no unrelated public functions');

select ok(not exists(select 1 from information_schema.table_privileges where grantee='service_role' and table_schema='public' and table_name='profiles'),
  'service_role has no direct access to profiles');
select ok(not exists(select 1 from information_schema.table_privileges where grantee='service_role' and table_schema='public' and table_name='attendance_sessions'),
  'service_role has no direct access to attendance');
select ok(not exists(select 1 from information_schema.table_privileges where grantee='service_role' and table_schema='public' and table_name='office_geofences'),
  'service_role has no direct access to geofences');
select ok(not has_function_privilege('service_role','public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint)','execute'),
  'service_role cannot call the verified attendance commit');
select ok(not has_function_privilege('service_role','public.record_attendance(public.attendance_action,double precision,double precision,double precision,timestamptz)','execute'),
  'service_role cannot call the legacy attendance writer');

select * from finish();
rollback;
