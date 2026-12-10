begin;
select plan(8);

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at)
values('65000000-0000-4000-8000-000000000001','authenticated','authenticated','phase412-self@example.invalid','',now(),now(),now());
insert into public.profiles(id,full_name,email,department,role,is_active)
values('65000000-0000-4000-8000-000000000001','Before Update','phase412-self@example.invalid','Old Dept','employee',true);

select ok(has_column_privilege('authenticated','public.profiles','full_name','UPDATE'),
  'signed-in users can update permitted profile names');
select ok(has_column_privilege('authenticated','public.profiles','department','UPDATE'),
  'signed-in users can update permitted profile departments');
select ok(not has_column_privilege('authenticated','public.profiles','role','UPDATE'),
  'signed-in users cannot directly change roles');
select ok(not has_column_privilege('authenticated','public.profiles','is_active','UPDATE'),
  'signed-in users cannot directly change account activation');
select ok(exists(select 1 from pg_policies where schemaname='public' and tablename='profiles'
  and policyname='employee edits own profile' and cmd='UPDATE'
  and qual like '%auth.uid()%' and with_check like '%auth.uid()%'),
  'profile self-update policy scopes rows to the caller');

set local role authenticated;
select set_config('request.jwt.claim.sub','65000000-0000-4000-8000-000000000001',true);
update public.profiles set full_name='Updated Employee',department='New Dept'
  where id='65000000-0000-4000-8000-000000000001';
reset role;
select is((select full_name from public.profiles where id='65000000-0000-4000-8000-000000000001'),'Updated Employee',
  'employee self-service can update their own name');
select is((select department from public.profiles where id='65000000-0000-4000-8000-000000000001'),'New Dept',
  'employee self-service can update their own department');
select is((select role::text from public.profiles where id='65000000-0000-4000-8000-000000000001'),'employee',
  'self-service field updates preserve the employee role');

select * from finish();
rollback;
