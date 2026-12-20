begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

select ok(not (select rolcanlogin from pg_roles where rolname = 'report_api_owner'), 'API owner cannot log in');
select ok(not (select rolsuper from pg_roles where rolname = 'report_api_owner'), 'API owner is not superuser');
select ok(not (select rolbypassrls from pg_roles where rolname = 'report_api_owner'), 'API owner cannot bypass RLS');
select ok((select rolcanlogin from pg_roles where rolname = 'report_worker'), 'worker has a login role');
select ok(not (select rolsuper or rolbypassrls from pg_roles where rolname = 'report_worker'), 'worker cannot bypass database protections');
select ok(not has_table_privilege('report_worker', 'public.profiles', 'select'), 'worker cannot read profiles directly');
select ok(not has_table_privilege('report_worker', 'public.attendance_sessions', 'select'), 'worker cannot read attendance directly');
select ok(not has_table_privilege('report_worker', 'reporting_private.report_deliveries', 'select'), 'worker cannot read the ledger directly');
select ok(not has_table_privilege('report_worker', 'public.attendance_sessions', 'insert,update,delete'), 'worker cannot write attendance');
select ok(not has_function_privilege('report_worker', 'public.record_attendance(public.attendance_action,double precision,double precision,double precision,timestamp with time zone)', 'execute'), 'worker cannot punch attendance');
select ok(has_function_privilege('report_worker', 'reporting_private.claim_next_delivery(integer)', 'execute'), 'worker can claim queued deliveries');
select ok(has_function_privilege('report_worker', 'reporting_private.fetch_claimed_employee_rows(uuid,uuid)', 'execute'), 'worker can fetch rows through a validated claim');
select ok((select pg_get_functiondef('reporting_private.claim_next_delivery(integer)'::regprocedure) like '%skip locked%'), 'delivery claim uses row locking with SKIP LOCKED');
select ok(not has_function_privilege('report_worker', 'reporting_private.grant_inactive_email_approval(uuid,text)', 'execute'), 'worker cannot administer approvals');
select ok(not has_function_privilege('authenticated', 'public.change_profile_email(uuid,text,text)', 'execute')
  and not has_function_privilege('service_role', 'public.change_profile_email(uuid,text,text)', 'execute'),
  'the legacy caller-supplied email RPC is unavailable to browser and service roles');
select ok(not has_function_privilege('anon', 'public.change_profile_email(uuid,text,text)', 'execute'), 'anonymous clients cannot call email RPC');
select ok(not has_column_privilege('authenticated', 'public.profiles', 'email', 'update'), 'clients cannot update profile email directly');
select ok(has_column_privilege('authenticated', 'public.profiles', 'full_name', 'update'), 'existing profile editing remains available');
select ok((select relrowsecurity from pg_class where oid='reporting_private.report_deliveries'::regclass), 'delivery ledger has RLS enabled');
select ok((select relrowsecurity from pg_class where oid='reporting_private.inactive_email_approval_events'::regclass), 'approval event history has RLS enabled');
select is((select count(*)::integer from pg_trigger where tgrelid='reporting_private.inactive_email_approval_events'::regclass and tgname='inactive_email_approval_events_append_only' and not tgisinternal), 1, 'approval events have an append-only trigger');

select * from finish();
rollback;
