begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
 ('71000000-0000-4000-8000-000000000001','authenticated','authenticated','active@example.invalid','',now(),now(),now()),
 ('71000000-0000-4000-8000-000000000002','authenticated','authenticated','inactive@example.invalid','',now(),now(),now()),
 ('71000000-0000-4000-8000-000000000003','authenticated','authenticated','admin@example.invalid','',now(),now(),now());
insert into public.profiles(id,full_name,email,role,is_active) values
 ('71000000-0000-4000-8000-000000000001','Active','active@example.invalid','employee',true),
 ('71000000-0000-4000-8000-000000000002','Inactive','inactive@example.invalid','employee',false),
 ('71000000-0000-4000-8000-000000000003','Admin','admin@example.invalid','admin',true);
insert into public.attendance_sessions(id,employee_id,punch_in_at,punch_in_lat,punch_in_lng,punch_in_accuracy_m)
values ('72000000-0000-4000-8000-000000000001','71000000-0000-4000-8000-000000000001',now(),1,1,5),
       ('72000000-0000-4000-8000-000000000002','71000000-0000-4000-8000-000000000002',now(),1,1,5);

set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from public.profiles),1,'active employee can read own profile only');
select is((select count(*)::integer from public.attendance_sessions),1,'active employee can read own attendance only');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000002',true);
select is((select count(*)::integer from public.profiles),0,'inactive employee cannot read own profile');
select is((select count(*)::integer from public.attendance_sessions),0,'inactive employee cannot read own attendance');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from public.profiles where id='71000000-0000-4000-8000-000000000002'),0,'employee cannot read another profile');
select is((select count(*)::integer from public.attendance_sessions where employee_id='71000000-0000-4000-8000-000000000002'),0,'employee cannot read another employee attendance');
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000003',true);
select is((select count(*)::integer from public.profiles),3,'active admin retains directory access');
select is((select count(*)::integer from public.attendance_sessions),2,'active admin retains attendance access');
reset role;
select ok(not has_table_privilege('report_worker','public.attendance_sessions','select'),'restricted reporting worker remains without direct attendance access');
select ok(not has_table_privilege('attendance_executor','public.attendance_sessions','select'),'attendance executor remains without direct attendance access');
select * from finish();
rollback;
