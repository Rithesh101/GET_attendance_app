-- Phase 4I production preflight. READ ONLY. Run separately by an authorized DB
-- administrator against the intended production database after migrations.
-- Output contains no email addresses, names, IDs, credential values, or rows.
-- Requires catalog visibility as a database administrator.
\set ON_ERROR_STOP on

-- Role flags and worker membership exposure.
select 'role:report_api_owner' as check_name,
       exists (select 1 from pg_roles where rolname='report_api_owner'
         and rolcanlogin=false and rolinherit=false and not rolsuper and not rolcreatedb and not rolcreaterole
         and not rolreplication and not rolbypassrls) as passed,
       'must exist, NOLOGIN, nonprivileged, no BYPASSRLS' as expected;
select 'role:report_worker' as check_name,
       exists (select 1 from pg_roles where rolname='report_worker'
         and rolcanlogin=true and not rolsuper and not rolcreatedb and not rolcreaterole
         and not rolreplication and not rolbypassrls and rolinherit=false
         and rolconnlimit=2) as passed,
       'must be dedicated LOGIN, NOINHERIT, nonprivileged, connection limit 2' as expected;
select 'worker_memberships' as check_name,
       not exists (select 1 from pg_auth_members m join pg_roles r on r.oid=m.roleid
          where m.member=(select oid from pg_roles where rolname='report_worker')
            and r.rolname not in ('report_worker')) as passed,
       'worker must not inherit or assume any other role' as expected;

-- Schema ownership and exposure.
select 'schema:reporting_private' as check_name,
       exists (select 1 from pg_namespace n join pg_roles r on r.oid=n.nspowner
         where n.nspname='reporting_private' and r.rolname='report_api_owner') as passed,
       'owner report_api_owner' as expected;
select 'required_schemas' as check_name,
       to_regnamespace('public') is not null and to_regnamespace('auth') is not null
         and to_regnamespace('extensions') is not null and to_regnamespace('reporting_private') is not null as passed,
       'Supabase public/auth/extensions and reporting_private schemas must exist' as expected;
select 'owner_no_public_create' as check_name,
       not has_schema_privilege('report_api_owner','public','CREATE') as passed,
       'temporary wrapper-creation privilege must have been revoked' as expected;
select 'schema:reporting_private_no_public_usage' as check_name,
       not has_schema_privilege('anon','reporting_private','USAGE')
         and not has_schema_privilege('authenticated','reporting_private','USAGE') as passed,
       'PUBLIC must not have USAGE' as expected;
-- Exact required worker RPC signatures and owner/security/search_path properties.
with required(signature) as (values
 ('reporting_private.reconcile_due_periods()'),
 ('reporting_private.claim_next_delivery(integer)'),
 ('reporting_private.validate_claimed_recipient(uuid,uuid)'),
 ('reporting_private.fetch_claimed_employee_rows(uuid,uuid)'),
 ('reporting_private.fetch_claimed_admin_rows(uuid,uuid)'),
 ('reporting_private.begin_smtp_attempt(uuid,uuid)'),
 ('reporting_private.record_delivery_result(uuid,uuid,reporting_private.smtp_result,text,text,integer)'),
 ('reporting_private.release_smtp_guard(uuid,uuid)'),
 ('reporting_private.recover_expired_claims()'),
 ('reporting_private.enqueue_period(reporting_private.report_type,date,date,uuid)'))
select 'worker_rpc:'||required.signature as check_name,
       coalesce(p.proowner=(select oid from pg_roles where rolname='report_api_owner')
         and p.prosecdef and exists (select 1 from unnest(p.proconfig) cfg where cfg like 'search_path=pg_catalog%'),false) as passed,
       'must exist, SECURITY DEFINER, owner report_api_owner, pinned pg_catalog-first search_path' as expected
from required left join pg_proc p on p.oid=to_regprocedure(required.signature);

with required(signature) as (values
 ('reporting_private.reconcile_due_periods()'),
 ('reporting_private.claim_next_delivery(integer)'),
 ('reporting_private.validate_claimed_recipient(uuid,uuid)'),
 ('reporting_private.fetch_claimed_employee_rows(uuid,uuid)'),
 ('reporting_private.fetch_claimed_admin_rows(uuid,uuid)'),
 ('reporting_private.begin_smtp_attempt(uuid,uuid)'),
 ('reporting_private.record_delivery_result(uuid,uuid,reporting_private.smtp_result,text,text,integer)'),
 ('reporting_private.release_smtp_guard(uuid,uuid)'),
 ('reporting_private.recover_expired_claims()'))
select 'worker_execute:'||required.signature as check_name,
       coalesce(has_function_privilege('report_worker',to_regprocedure(required.signature),'EXECUTE'),false) as passed,
       'worker must execute the RPC' as expected
from required;
select 'worker_private_rpc_surface' as check_name,
       count(*)=9 as passed,
       'worker should execute exactly nine private RPCs; enqueue_period is owner-only' as expected
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='reporting_private' and has_function_privilege('report_worker',p.oid,'EXECUTE');

with required(signature) as (values
 ('public.change_designated_admin(uuid,text)'),
 ('public.grant_inactive_email_approval(uuid,text)'),
 ('public.revoke_inactive_email_approval(uuid,text)'),
 ('public.change_profile_email(uuid,text,text)'),
 ('public.authorize_historical_period(text,date,date,text)'))
select 'application_rpc_owner:'||required.signature as check_name,
       coalesce(p.proowner=(select oid from pg_roles where rolname='report_api_owner')
         and p.prosecdef and exists (select 1 from unnest(p.proconfig) cfg where cfg like 'search_path=pg_catalog%'),false) as passed,
       'must exist, SECURITY DEFINER, owner report_api_owner, pinned pg_catalog-first search_path' as expected
from required left join pg_proc p on p.oid=to_regprocedure(required.signature);

-- No direct worker access to application or private ledger relations.
select 'worker_no_application_table_access' as check_name,
       not exists (
         select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
         where n.nspname in ('public','auth') and c.relkind in ('r','p','v','m','f')
           and (has_table_privilege('report_worker',c.oid,'SELECT')
             or has_table_privilege('report_worker',c.oid,'INSERT')
             or has_table_privilege('report_worker',c.oid,'UPDATE')
             or has_table_privilege('report_worker',c.oid,'DELETE'))
       ) as passed,
       'no direct SELECT/INSERT/UPDATE/DELETE on public/auth tables or views' as expected;
select 'worker_no_private_table_access' as check_name,
       not exists (
         select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='reporting_private' and c.relkind in ('r','p','v','m','f')
           and (has_table_privilege('report_worker',c.oid,'SELECT')
             or has_table_privilege('report_worker',c.oid,'INSERT')
             or has_table_privilege('report_worker',c.oid,'UPDATE')
             or has_table_privilege('report_worker',c.oid,'DELETE'))
       ) as passed,
       'worker must use functions, not direct private ledger access' as expected;
select 'api_owner_narrow_columns' as check_name,
       has_column_privilege('report_api_owner','public.profiles','id','SELECT')
         and has_column_privilege('report_api_owner','public.profiles','full_name','SELECT')
         and has_column_privilege('report_api_owner','public.profiles','email','SELECT')
         and has_column_privilege('report_api_owner','public.profiles','role','SELECT')
         and has_column_privilege('report_api_owner','public.profiles','is_active','SELECT')
         and has_column_privilege('report_api_owner','public.profiles','email','UPDATE')
         and not has_column_privilege('report_api_owner','public.profiles','created_at','SELECT')
         and not has_column_privilege('report_api_owner','public.profiles','department','SELECT')
         and has_column_privilege('report_api_owner','public.attendance_sessions','id','SELECT')
         and has_column_privilege('report_api_owner','public.attendance_sessions','employee_id','SELECT')
         and has_column_privilege('report_api_owner','public.attendance_sessions','punch_in_at','SELECT')
         and has_column_privilege('report_api_owner','public.attendance_sessions','punch_out_at','SELECT')
         and not has_column_privilege('report_api_owner','public.attendance_sessions','punch_in_lat','SELECT')
         and not has_column_privilege('report_api_owner','public.attendance_sessions','punch_in_lng','SELECT')
         and not has_column_privilege('report_api_owner','public.attendance_sessions','punch_out_lat','SELECT')
         and not has_column_privilege('report_api_owner','public.attendance_sessions','punch_out_lng','SELECT') as passed,
       'API owner must have only needed column access and no GPS reads' as expected;

-- Core relations, RLS, constraints, and required indexes.
select 'reporting_relations' as check_name,
       count(*)=7 as passed,
       'seven ledger/config/audit relations must exist' as expected
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='reporting_private' and c.relname in
 ('inactive_email_approval_grants','inactive_email_approval_events',
  'designated_admin_config','designated_admin_audit','historical_period_authorizations',
  'report_deliveries','report_delivery_attempts');
select 'reporting_rls_enabled' as check_name,
       count(*)=7 and bool_and(c.relrowsecurity) as passed,
       'RLS enabled on all seven reporting relations' as expected
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='reporting_private' and c.relname in
 ('inactive_email_approval_grants','inactive_email_approval_events','designated_admin_config',
  'designated_admin_audit','historical_period_authorizations','report_deliveries','report_delivery_attempts');
select 'reporting_rls_policies' as check_name,
       count(*)=10 as passed,
       'ten reporting_private policies required across reporting ledger/config relations' as expected
from pg_policies where schemaname='reporting_private';
select 'application_context_policies' as check_name,
       count(*)=3 as passed,
       'three report_api_owner context policies required on profiles and attendance_sessions' as expected
from pg_policies where schemaname='public'
  and policyname in ('reporting_api_profile_context_read','reporting_api_session_context_read','reporting_api_profile_email_update');
select 'required_indexes' as check_name,
       count(*)=4 as passed,
       'attendance_reporting_range_idx and three report_deliveries indexes required' as expected
from pg_indexes where (schemaname='public' and indexname='attendance_reporting_range_idx')
   or (schemaname='reporting_private' and indexname in
       ('report_deliveries_claim_idx','report_deliveries_expired_lease_idx','report_deliveries_profile_idx'));
select 'delivery_constraints' as check_name,
       count(*)=3 as passed,
       'unique period, idempotency key, and valid period constraints required' as expected
from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
where n.nspname='reporting_private' and t.relname='report_deliveries'
  and c.conname in ('unique_delivery_period','report_deliveries_idempotency_key_key','valid_delivery_period');

-- Admin designation and approval state: expose only booleans/counts, never identity.
select 'designated_admin_state' as check_name,
       count(*)=1 and bool_and(p.is_active and p.role::text='admin') as passed,
       'exactly one designation targeting an active admin' as expected
from reporting_private.designated_admin_config c
join public.profiles p on p.id=c.profile_id where c.singleton=true;
select 'approval_state_summary' as check_name,
       (select count(*) from reporting_private.inactive_email_approval_grants) as grants_recorded,
       (select count(*) from reporting_private.inactive_email_approval_events where action='granted') as grants_events,
       (select count(*) from reporting_private.inactive_email_approval_events where action='revoked') as revocation_events,
       'counts only; designated admin must confirm needed current approvals through approved workflow' as instruction;

-- Required public application RPC exposure and worker non-exposure.
with required(signature) as (values
 ('public.change_designated_admin(uuid,text)'),
 ('public.grant_inactive_email_approval(uuid,text)'),
 ('public.revoke_inactive_email_approval(uuid,text)'),
 ('public.change_profile_email(uuid,text,text)'),
 ('public.authorize_historical_period(text,date,date,text)'))
select 'authenticated_rpc:'||required.signature as check_name,
       coalesce(has_function_privilege('authenticated',to_regprocedure(required.signature),'EXECUTE')
         and not has_function_privilege('anon',to_regprocedure(required.signature),'EXECUTE')
         and not exists (select 1 from pg_proc p,
              lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             where p.oid=to_regprocedure(required.signature) and a.grantee=0 and a.privilege_type='EXECUTE'),false) as passed,
       'authenticated only; no anon/PUBLIC execute' as expected
from required;
select 'worker_no_public_admin_rpc' as check_name,
       not has_function_privilege('report_worker','public.change_designated_admin(uuid,text)','EXECUTE')
         and not has_function_privilege('report_worker','public.grant_inactive_email_approval(uuid,text)','EXECUTE')
         and not has_function_privilege('report_worker','public.revoke_inactive_email_approval(uuid,text)','EXECUTE')
         and not has_function_privilege('report_worker','public.change_profile_email(uuid,text,text)','EXECUTE')
         and not has_function_privilege('report_worker','public.authorize_historical_period(text,date,date,text)','EXECUTE') as passed,
       'worker must not execute administrator application RPCs' as expected;

-- Migration history: expected exact Phase 4 reporting version set.
with expected(version) as (values
 ('001'),('002'),('003'),
 ('20261208010000'),('20261208010100'),('20261208010200'),('20261208010300'),
 ('20261208010400'),('20261208010450'),('20261208010500'),('20261208010600'),
 ('20261208010700'),('20261208010800'),('20261208010900'),('20261208011000'),
 ('20261208011100'))
select 'migration:'||e.version as check_name,
       to_regclass('supabase_migrations.schema_migrations') is not null
       and exists (select 1 from supabase_migrations.schema_migrations m where m.version=e.version) as passed,
       'version must be recorded as applied; confirm checksums against approved release manifest' as expected
from expected e;

-- Manual review required: confirm column privileges of report_api_owner remain
-- limited to profiles(id,full_name,email,role,is_active), profiles.email UPDATE,
-- and attendance_sessions(id,employee_id,punch_in_at,punch_out_at). This script
-- deliberately does not print ACL rows because owner names and policy metadata
-- may be sensitive; use pg_catalog.has_column_privilege for an approved review.
