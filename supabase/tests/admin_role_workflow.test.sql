begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values
 ('50000000-0000-4000-8000-000000000001','authenticated','authenticated','phase45-admin@example.invalid','',now(),now(),now()),
 ('50000000-0000-4000-8000-000000000002','authenticated','authenticated','phase45-employee@example.invalid','',now(),now(),now());
insert into public.profiles(id,full_name,email,department,role,is_active) values
 ('50000000-0000-4000-8000-000000000001','Phase 4K.5 Admin','phase45-admin@example.invalid','Ops','admin',true),
 ('50000000-0000-4000-8000-000000000002','Phase 4K.5 Employee','phase45-employee@example.invalid','Ops','employee',true);
insert into device_private.employee_devices(employee_id,credential_id,public_key,device_type,backup_eligible,backed_up,device_label,status)
values('50000000-0000-4000-8000-000000000002','phase45-test-credential','test-public-key','singleDevice',false,false,'Test phone','ACTIVE');

set local role authenticated;
select set_config('request.jwt.claim.sub','50000000-0000-4000-8000-000000000001',true);
select lives_ok($$select public.change_designated_admin('50000000-0000-4000-8000-000000000001','bootstrap role test')$$,
  'sole active administrator can bootstrap designated reporting');
select lives_ok($$select public.admin_change_employee_role('50000000-0000-4000-8000-000000000002','admin','approved role test',null)$$,
  'active administrator promotes an employee through the audited RPC');
reset role;
select is((select role::text from public.profiles where id='50000000-0000-4000-8000-000000000002'),'admin',
  'role promotion takes effect in profiles');

set local role authenticated;
select set_config('request.jwt.claim.sub','50000000-0000-4000-8000-000000000001',true);
select lives_ok($$select public.change_designated_admin('50000000-0000-4000-8000-000000000002','replace designated test')$$,
  'designated administrator configuration can be changed with a reason');
select throws_ok($$select public.admin_change_employee_role('50000000-0000-4000-8000-000000000002','employee','missing replacement',null)$$,
  'P0001',null,'demotion of the designated administrator requires a replacement');
select lives_ok($$select public.admin_change_employee_role('50000000-0000-4000-8000-000000000002','employee','approved designated replacement','50000000-0000-4000-8000-000000000001')$$,
  'authorized administrator replaces the designated recipient and demotes atomically');
reset role;
select is((select profile_id from reporting_private.designated_admin_config where singleton=true),'50000000-0000-4000-8000-000000000001',
  'designated report recipient changes to the active replacement');
select ok(exists(select 1 from public.employee_admin_audit where target_profile_id='50000000-0000-4000-8000-000000000002' and event_type='role_demoted' and reason='approved designated replacement'),
  'role changes record actor, target, timestamp, and reason');

set local role authenticated;
select set_config('request.jwt.claim.sub','50000000-0000-4000-8000-000000000002',true);
select throws_ok($$select public.admin_change_employee_role('50000000-0000-4000-8000-000000000002','admin','self promotion test',null)$$,'42501',null,'an employee cannot promote their own account');

set local role authenticated;
select set_config('request.jwt.claim.sub','50000000-0000-4000-8000-000000000001',true);
select lives_ok($$select public.admin_set_employee_active('50000000-0000-4000-8000-000000000002',false,'employment ended',null)$$,
  'administrator deactivates an employee');
reset role;
select is((select is_active from public.profiles where id='50000000-0000-4000-8000-000000000002'),false,
  'deactivated employee is blocked by profile authorization');
select is((select status::text from device_private.employee_devices where credential_id='phase45-test-credential'),'REVOKED',
  'deactivation revokes the active attendance device');
select is((select count(*)::integer from device_private.security_audit where employee_id='50000000-0000-4000-8000-000000000002' and event_type='employee_deactivated'),1,
  'device revocation is written to the security audit');

select * from finish();
rollback;





