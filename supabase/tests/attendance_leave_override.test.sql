begin;
create extension if not exists pgtap with schema extensions;
select plan(23);
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at) values
 ('71000000-0000-4000-8000-000000000001','authenticated','authenticated','leave-admin@example.invalid','',now(),now(),now()),
 ('71000000-0000-4000-8000-000000000002','authenticated','authenticated','leave-employee@example.invalid','',now(),now(),now());
insert into public.profiles(id,full_name,email,department,role,is_active) values
 ('71000000-0000-4000-8000-000000000001','Leave Test Admin','leave-admin@example.invalid','Test','admin',true),
 ('71000000-0000-4000-8000-000000000002','Leave Test Employee','leave-employee@example.invalid','Test','employee',true);
insert into public.attendance_sessions(employee_id,punch_in_at,punch_in_lat,punch_in_lng,punch_in_accuracy_m,punch_out_at,punch_out_lat,punch_out_lng,punch_out_accuracy_m)
values('71000000-0000-4000-8000-000000000002','2026-12-01T04:00:00Z',12.9,77.6,10,'2026-12-01T12:00:00Z',12.9,77.6,10);
create temporary table approved_override_id(id uuid);
grant select,insert on approved_override_id to authenticated;
select ok((select relrowsecurity from pg_class where oid='public.attendance_leave_overrides'::regclass),'leave override data has RLS enabled');
select ok((select relrowsecurity from pg_class where oid='public.attendance_leave_override_audit'::regclass),'leave override audit has RLS enabled');
select ok(not has_table_privilege('authenticated','public.attendance_leave_overrides','select,insert,update,delete'),'authenticated browser cannot directly read or change leave approvals');
select ok(not has_table_privilege('authenticated','public.attendance_leave_override_audit','select,insert,update,delete'),'authenticated browser cannot directly change leave audit');
select ok(has_column_privilege('attendance_admin_api_owner','public.profiles','id','select') and has_column_privilege('attendance_admin_api_owner','public.profiles','role','select') and has_column_privilege('attendance_admin_api_owner','public.profiles','is_active','select') and not has_column_privilege('attendance_admin_api_owner','public.profiles','full_name','select'),'leave RPC owner sees only profile authorization columns');
select ok(not has_table_privilege('attendance_admin_api_owner','public.attendance_sessions','select'),'leave RPC owner cannot read attendance history');
select ok((select not rolcanlogin and not rolsuper and not rolbypassrls from pg_roles where rolname='attendance_admin_api_owner') and (select prosecdef and proconfig @> array['search_path=pg_catalog, public, pg_temp'] from pg_proc where oid='public.admin_approve_leave_override(uuid,date,date,text,text)'::regprocedure),'leave RPCs use a restricted non-login definer and fixed search path');
select ok(has_function_privilege('authenticated','public.admin_approve_leave_override(uuid,date,date,text,text)','execute'),'approval RPC performs admin authorization server-side');
select ok(has_function_privilege('authenticated','public.admin_revoke_leave_override(uuid,text)','execute'),'revocation RPC performs admin authorization server-side');
select ok(not has_function_privilege('anon','public.admin_approve_leave_override(uuid,date,date,text,text)','execute'),'anonymous callers cannot approve leave');
select ok(not has_function_privilege('anon','public.admin_revoke_leave_override(uuid,text)','execute'),'anonymous callers cannot revoke leave');
select ok((select pg_get_functiondef('public.admin_approve_leave_override(uuid,date,date,text,text)'::regprocedure) like '%actor=p_employee_id%' and pg_get_functiondef('public.admin_approve_leave_override(uuid,date,date,text,text)'::regprocedure) like '%daterange%'), 'approval rejects self-approval and overlapping duplicates');
select ok((select pg_get_functiondef('public.admin_revoke_leave_override(uuid,text)'::regprocedure) like '%for update%' and pg_get_functiondef('public.admin_revoke_leave_override(uuid,text)'::regprocedure) like '%attendance_leave_override_audit%'), 'revocation is locked and separately audited');

set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000002',true);
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-02','2026-12-02','Personal','self approval')$$,'42501',null,'employees cannot approve leave, including their own');
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-05','2026-12-02','Personal','reversed dates')$$,'42501',null,'employee is unauthorized before date mutation');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','71000000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000001','2026-12-02','2026-12-02','Personal','self approval')$$,'42501',null,'admin cannot approve own leave');
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-05','2026-12-02','Personal','reversed dates')$$,'P0001',null,'reversed date range is rejected');
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-02','2027-04-01','Personal','range too long')$$,'P0001',null,'excessive range is rejected');
select lives_ok($$insert into pg_temp.approved_override_id select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-02','2026-12-03','Personal','approved synthetic test')$$,'administrator can approve leave in a valid date range');
select throws_ok($$select public.admin_approve_leave_override('71000000-0000-4000-8000-000000000002','2026-12-03','2026-12-04','Personal','duplicate overlap')$$,'P0001',null,'overlapping duplicate approval is rejected');
select lives_ok(format('select public.admin_revoke_leave_override(%L::uuid,%L)',(select id from pg_temp.approved_override_id),'test reversal'),'administrator can separately revoke approval');
reset role;
select is((select count(*)::integer from public.attendance_sessions where employee_id='71000000-0000-4000-8000-000000000002'),1,'leave approval and revocation preserve original punch history');
select is((select count(*)::integer from public.attendance_leave_override_audit where event_type in ('approved','revoked')),2,'approval and reversal each have an audit event');
select * from finish();
rollback;
