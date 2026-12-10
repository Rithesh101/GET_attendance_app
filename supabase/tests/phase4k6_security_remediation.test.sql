begin;
select plan(10);
select ok(not has_function_privilege('authenticated','public.change_profile_email(uuid,text,text)','execute'),
  'authenticated clients cannot execute the legacy profile email RPC');
select ok(not has_function_privilege('service_role','public.change_profile_email(uuid,text,text)','execute'),
  'service role cannot execute the legacy profile email RPC');
select ok(has_function_privilege('authenticated','public.change_designated_admin(uuid,text)','execute'),
  'authenticated admin workflow retains the audited designation RPC');
select ok(not has_table_privilege('service_role','public.employee_admin_audit','UPDATE'),
  'service role cannot update employee audit history');
select ok(not has_table_privilege('service_role','public.employee_admin_audit','DELETE'),
  'service role cannot delete employee audit history');
select ok(not has_table_privilege('service_role','public.employee_admin_audit','TRUNCATE'),
  'service role cannot truncate employee audit history');
select ok(not has_table_privilege('service_role','public.employee_invitations','TRUNCATE'),
  'service role cannot truncate invitations');
select ok(not has_function_privilege('authenticated','public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint)','execute'),
  'authenticated clients cannot commit attendance directly');
select ok(not has_function_privilege('service_role','public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint)','execute'),
  'ordinary service role cannot commit attendance');
select ok(has_function_privilege('attendance_executor','public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint)','execute'),
  'dedicated attendance executor retains the commit allowlist');
select * from finish();
rollback;
