begin;
select plan(22);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_user_meta_data,created_at,updated_at)
values
 ('64000000-0000-4000-8000-000000000001','authenticated','authenticated','phase412-admin@example.invalid','',now(),'{}'::jsonb,now(),now()),
 ('64000000-0000-4000-8000-000000000002','authenticated','authenticated','phase412-employee@example.invalid','',now(),'{}'::jsonb,now(),now()),
 ('64000000-0000-4000-8000-000000000003','authenticated','authenticated','phase412-direct-insert@example.invalid','',now(),'{}'::jsonb,now(),now());
insert into public.profiles(id,full_name,email,department,role,is_active)
values
 ('64000000-0000-4000-8000-000000000001','Phase 4K.12 Admin','phase412-admin@example.invalid','Ops','admin',true),
 ('64000000-0000-4000-8000-000000000002','Phase 4K.12 Employee','phase412-employee@example.invalid','Ops','employee',true);

select ok(not has_table_privilege('authenticated','public.profiles','INSERT'),
  'authenticated users cannot directly insert profiles');
select ok(not has_table_privilege('authenticated','public.profiles','DELETE'),
  'authenticated users cannot directly delete profiles');
select ok(not exists(
  select 1 from pg_class c,
    lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   where c.oid='public.profiles'::regclass and a.grantee=0
     and a.privilege_type in ('INSERT','DELETE')
), 'PUBLIC has no direct profile INSERT or DELETE privilege');

select throws_ok($$select public.employee_admin_profile_api('actor','64000000-0000-4000-8000-000000000001')$$,
  '42501',null,'an ordinary database session cannot invoke the scoped API without executor session identity');

set local role authenticated;
select set_config('request.jwt.claim.sub','64000000-0000-4000-8000-000000000002',true);
select throws_ok($$insert into public.profiles(id,full_name,email,role,is_active)
  values('64000000-0000-4000-8000-000000000003','Unauthorized Admin','phase412-direct-insert@example.invalid','admin',true)$$,
  '42501',null,'an employee cannot create an admin profile through direct SQL');
select throws_ok($$delete from public.profiles where id='64000000-0000-4000-8000-000000000002'$$,
  '42501',null,'an employee cannot delete a profile through direct SQL');
reset role;
select ok(not exists(select 1 from public.profiles where id='64000000-0000-4000-8000-000000000003'),
  'a denied direct admin-profile insert creates no profile');

select ok(not has_table_privilege('anon','public.employee_invitations','select,insert,update,delete'),
  'anonymous users cannot read or alter invitations');
select ok(not has_table_privilege('authenticated','public.employee_invitations','select,insert,update,delete'),
  'signed-in users cannot directly read or alter invitation state');
select ok(not has_table_privilege('authenticated','public.employee_admin_audit','select,insert,update,delete'),
  'signed-in users cannot directly read or alter administrator audit');
select ok(has_function_privilege('authenticated','public.admin_change_employee_role(uuid,public.app_role,text,uuid)','execute'),
  'signed-in callers can use the server-authorized role RPC');
select ok(not has_function_privilege('anon','public.admin_change_employee_role(uuid,public.app_role,text,uuid)','execute'),
  'anonymous callers cannot change roles');
select ok(has_function_privilege('authenticated','public.admin_set_employee_active(uuid,boolean,text,uuid)','execute'),
  'signed-in callers can use the server-authorized activation RPC');
select ok(not has_column_privilege('authenticated','public.profiles','role','UPDATE'),
  'direct browser role mutation remains revoked');
select ok(not has_column_privilege('authenticated','public.profiles','is_active','UPDATE'),
  'direct browser activation mutation remains revoked');
select ok(not has_table_privilege('service_role','public.profiles','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'service role cannot directly access profiles');
select ok(has_function_privilege('employee_admin_executor','public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
  'the dedicated Edge identity can call the restricted profile API');
select ok(not has_function_privilege('service_role','public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
  'service role cannot call the restricted profile API');
select ok(not has_function_privilege('authenticated','public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
  'browser sessions cannot call the privileged profile API');
select ok(not has_function_privilege('anon','public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
  'anonymous sessions cannot call the privileged profile API');
select ok((select relrowsecurity from pg_class where oid='public.employee_invitations'::regclass),
  'invitation records have RLS enabled');
select ok((select relrowsecurity from pg_class where oid='public.employee_admin_audit'::regclass),
  'administrator audit has RLS enabled');

select * from finish();
rollback;
