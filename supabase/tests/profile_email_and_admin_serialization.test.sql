begin;
select plan(12);

select ok(has_function_privilege('service_role','public.sync_verified_profile_email(uuid,text)','execute'),
  'only a server-side service can request verified email synchronization');
select ok(not has_function_privilege('authenticated','public.sync_verified_profile_email(uuid,text)','execute'),
  'browser sessions cannot directly synchronize profile email');
select ok(not has_function_privilege('anon','public.sync_verified_profile_email(uuid,text)','execute'),
  'anonymous sessions cannot synchronize profile email');
select ok(has_function_privilege('authenticated','public.get_designated_admin_profile_id()','execute'),
  'signed-in administrators can retrieve the designated recipient through an authorized RPC');
select ok(not has_function_privilege('anon','public.get_designated_admin_profile_id()','execute'),
  'anonymous callers cannot inspect the designated recipient');
select ok(not has_function_privilege('authenticated','public.admin_change_employee_role_unlocked(uuid,public.app_role,text,uuid)','execute'),
  'unlocked role-change implementation cannot be called directly by browsers');
select ok(not has_function_privilege('authenticated','public.admin_set_employee_active_unlocked(uuid,boolean,text,uuid)','execute'),
  'unlocked account-state implementation cannot be called directly by browsers');
select ok(position('pg_advisory_xact_lock' in pg_get_functiondef('public.admin_change_employee_role(uuid,public.app_role,text,uuid)'::regprocedure))>0,
  'role changes serialize to protect the last administrator');
select ok(position('pg_advisory_xact_lock' in pg_get_functiondef('public.admin_set_employee_active(uuid,boolean,text,uuid)'::regprocedure))>0,
  'deactivation serializes to protect the last administrator');
select ok(position('pg_advisory_xact_lock' in pg_get_functiondef('public.change_designated_admin(uuid,text)'::regprocedure))>0
  and position('772001' in pg_get_functiondef('public.change_designated_admin(uuid,text)'::regprocedure))>0,
  'designation changes take the shared administrator lock');
select ok(position('pg_advisory_xact_lock(991100' in pg_get_functiondef('public.admin_set_employee_active(uuid,boolean,text,uuid)'::regprocedure))>0,
  'deactivation coordinates with the per-recipient delivery lock');
select ok(position('pg_advisory_xact_lock(991100' in pg_get_functiondef('public.sync_verified_profile_email(uuid,text)'::regprocedure))>0,
  'verified email synchronization coordinates with report delivery');

select * from finish();
rollback;
