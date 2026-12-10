begin;
create extension if not exists pgtap with schema extensions;
select plan(43);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('10000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'test-admin@example.invalid', '', now(), now(), now()),
  ('10000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'test-inactive@example.invalid', '', now(), now(), now()),
  ('10000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'test-active-one@example.invalid', '', now(), now(), now()),
  ('10000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'test-active-two@example.invalid', '', now(), now(), now()),
  ('10000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'test-nondesignated-admin@example.invalid', '', now(), now(), now());
insert into public.profiles(id, full_name, email, role, is_active)
values
  ('10000000-0000-4000-8000-000000000001', 'Rollback Test Admin', 'test-admin@example.invalid', 'admin', true),
  ('10000000-0000-4000-8000-000000000002', 'Rollback Test Employee', 'test-inactive@example.invalid', 'employee', false),
  ('10000000-0000-4000-8000-000000000003', 'Rollback Active One', 'test-active-one@example.invalid', 'employee', true),
  ('10000000-0000-4000-8000-000000000004', 'Rollback Active Two', 'test-active-two@example.invalid', 'employee', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select is(public.change_designated_admin('10000000-0000-4000-8000-000000000001', 'bootstrap test'), 1::bigint, 'sole active admin can bootstrap designation');
select ok(public.grant_inactive_email_approval('10000000-0000-4000-8000-000000000002', 'temporary approved reporting address') is not null, 'designated admin can grant inactive email approval');
reset role;

insert into public.profiles(id, full_name, email, role, is_active)
values ('10000000-0000-4000-8000-000000000005', 'Rollback Non-designated Admin', 'test-nondesignated-admin@example.invalid', 'admin', true);

select ok(reporting_private.has_current_inactive_approval('10000000-0000-4000-8000-000000000002', 'test-inactive@example.invalid'), 'approval is current for the exact email');
insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, idempotency_key
) values (
  'weekly', 'employee_self', '2026-11-02 00:00:00+05:30', '2026-11-09 00:00:00+05:30',
  '10000000-0000-4000-8000-000000000002', 'test-inactive@example.invalid', 'pending', 'rollback-workflow-pending'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select ok(not has_function_privilege('authenticated','public.change_profile_email(uuid,text,text)','execute'),
  'authenticated users cannot call the revoked legacy profile email RPC');
select ok(public.authorize_historical_period('weekly', '2026-10-05', '2026-10-12', 'rollback test historical request') is not null, 'designated admin can authorize a complete period older than 30 days');
select throws_ok($$select public.authorize_historical_period('weekly', '2026-10-06', '2026-10-13', 'invalid weekly bounds')$$, '22023', null, 'invalid weekly boundaries are rejected');
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000002', true);
select throws_ok($$select public.change_designated_admin('10000000-0000-4000-8000-000000000001', 'unauthorized test')$$, '42501', null, 'non-admin cannot change designated admin');
reset role;

-- Email changes are synchronized only after Supabase Auth has confirmed the
-- new address. Simulate the unverified attempt, then Auth's confirmed state,
-- and exercise the service-only synchronization entry point.
set local role service_role;
select throws_ok($$select public.sync_verified_profile_email('10000000-0000-4000-8000-000000000002','test-updated@example.invalid')$$,
  '42501', null, 'an email not yet confirmed by Supabase Auth cannot be synchronized');
reset role;
select is((select email from public.profiles where id='10000000-0000-4000-8000-000000000002'),
  'test-inactive@example.invalid', 'profile keeps its previous email before Auth verification');
update auth.users set email='test-updated@example.invalid',email_confirmed_at=clock_timestamp()
  where id='10000000-0000-4000-8000-000000000002';
set local role service_role;
select lives_ok($$select public.sync_verified_profile_email('10000000-0000-4000-8000-000000000002','test-updated@example.invalid')$$,
  'service role synchronizes the email confirmed by Supabase Auth');
reset role;

select ok(not reporting_private.has_current_inactive_approval('10000000-0000-4000-8000-000000000002', 'test-inactive@example.invalid'), 'email change invalidates prior approval');
select is((select delivery_status::text from reporting_private.report_deliveries where idempotency_key = 'rollback-workflow-pending'), 'suppressed', 'email change suppresses pending employee delivery');
select is((select suppression_reason from reporting_private.report_deliveries where idempotency_key = 'rollback-workflow-pending'), 'email_changed', 'suppression records the email change reason');
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select ok(public.grant_inactive_email_approval('10000000-0000-4000-8000-000000000002', 'rollback revocation test') is not null, 'new exact-email approval can be granted');
reset role;
select ok(reporting_private.has_current_inactive_approval('10000000-0000-4000-8000-000000000002', 'test-updated@example.invalid'), 'new email approval is current');
set local role authenticated;
select is(public.revoke_inactive_email_approval('10000000-0000-4000-8000-000000000002', 'rollback revocation test'), 1, 'designated admin revokes current approval');
reset role;
select ok(not reporting_private.has_current_inactive_approval('10000000-0000-4000-8000-000000000002', 'test-updated@example.invalid'), 'revocation takes effect immediately');

insert into public.attendance_sessions(employee_id, punch_in_at, punch_in_lat, punch_in_lng, punch_in_accuracy_m)
values
  ('10000000-0000-4000-8000-000000000003', '2026-11-03 10:00:00+05:30', 0, 0, 5),
  ('10000000-0000-4000-8000-000000000004', '2026-11-04 10:00:00+05:30', 0, 0, 5);
insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, idempotency_key
) values
  ('weekly', 'employee_self', '2026-11-02 00:00:00+05:30', '2026-11-09 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'pending', 'rollback-active-claim'),
  ('weekly', 'employee_self', '2026-10-26 00:00:00+05:30', '2026-11-02 00:00:00+05:30', '10000000-0000-4000-8000-000000000002', 'test-updated@example.invalid', 'pending', 'rollback-inactive-default-deny'),
  ('weekly', 'admin_team', '2026-10-19 00:00:00+05:30', '2026-10-26 00:00:00+05:30', '10000000-0000-4000-8000-000000000005', 'test-nondesignated-admin@example.invalid', 'pending', 'rollback-invalid-admin-claim');

set local role report_worker;
with claimed as materialized (
  select * from reporting_private.claim_next_delivery(300)
), own_rows as materialized (
  select e.* from claimed c cross join lateral reporting_private.fetch_claimed_employee_rows(c.claimed_delivery_id, c.claim_token) e
), claim_metadata as materialized (
  select set_config('phase4e.employee_claim_id', claimed_delivery_id::text, true),
         set_config('phase4e.employee_claim_token', claim_token::text, true)
    from claimed
)
select set_config('phase4e.employee_row_count', (select count(*)::text from own_rows), true)
  from claim_metadata;
select set_config('phase4e.denied_claim_count', (select count(*)::text from reporting_private.claim_next_delivery(300)), true);
reset role;
select throws_ok(
  'select * from reporting_private.fetch_claimed_employee_rows(''10000000-0000-4000-8000-000000000099'',''' || current_setting('phase4e.employee_claim_token') || ''')',
  '42501', null, 'a claim token cannot be reused with a different delivery id');
select is(current_setting('phase4e.employee_row_count')::integer, 1, 'employee claim returns only that employee attendance row');
select is(current_setting('phase4e.denied_claim_count')::integer, 0, 'inactive and non-designated admin deliveries are denied');

select is((select delivery_status::text from reporting_private.report_deliveries where idempotency_key = 'rollback-inactive-default-deny'), 'suppressed', 'inactive employee defaults to no delivery');
select is((select delivery_status::text from reporting_private.report_deliveries where idempotency_key = 'rollback-invalid-admin-claim'), 'suppressed', 'admin delivery requires current designation');
select throws_ok($$insert into reporting_private.report_deliveries(report_type,delivery_scope,period_start,period_end,recipient_profile_id,recipient_email_snapshot,idempotency_key) values ('weekly','employee_self','2026-11-02 00:00:00+05:30','2026-11-09 00:00:00+05:30','10000000-0000-4000-8000-000000000003','test-active-one@example.invalid','rollback-duplicate-period')$$, '23505', null, 'duplicate delivery period is rejected');

insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, idempotency_key
) values ('weekly', 'admin_team', '2026-11-02 00:00:00+05:30', '2026-11-09 00:00:00+05:30',
  '10000000-0000-4000-8000-000000000001', 'test-admin@example.invalid', 'pending', 'rollback-admin-claim');
set local role report_worker;
with claimed as materialized (
  select * from reporting_private.claim_next_delivery(300)
), team_rows as materialized (
  select e.* from claimed c cross join lateral reporting_private.fetch_claimed_admin_rows(c.claimed_delivery_id, c.claim_token) e
)
select set_config('phase4e.admin_row_count', (select count(*)::text from team_rows), true);
reset role;
select is(current_setting('phase4e.admin_row_count')::integer, 2, 'designated admin report retrieves team rows');

update public.profiles set is_active = false where id = '10000000-0000-4000-8000-000000000001';
insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, idempotency_key
) values (
  'weekly', 'admin_team', '2026-11-09 00:00:00+05:30', '2026-11-16 00:00:00+05:30',
  '10000000-0000-4000-8000-000000000001', 'test-admin@example.invalid', 'pending', 'rollback-inactive-designated-admin'
);
set local role report_worker;
select set_config('phase4e.inactive_admin_claim_count', (select count(*)::text from reporting_private.claim_next_delivery(300)), true);
reset role;
select is((select delivery_status::text from reporting_private.report_deliveries where idempotency_key = 'rollback-inactive-designated-admin'), 'suppressed', 'inactive designated admin is suppressed at claim time');

insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, attempt_count, claim_token, lease_owner, lease_expires_at, idempotency_key
) values (
  'weekly', 'employee_self', '2026-10-12 00:00:00+05:30', '2026-10-19 00:00:00+05:30',
  '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 1,
  '20000000-0000-4000-8000-000000000001', 'test-worker', now() - interval '1 minute', 'rollback-expired-claim'
);
insert into reporting_private.report_delivery_attempts(delivery_id, attempt_number)
select delivery_id, 1 from reporting_private.report_deliveries where idempotency_key = 'rollback-expired-claim';
set local role report_worker;
select set_config('phase4e.recovered_claim_count', reporting_private.recover_expired_claims()::text, true);
reset role;
select is(current_setting('phase4e.recovered_claim_count')::integer, 1, 'expired claim is recovered');
select is((select delivery_status::text from reporting_private.report_deliveries where idempotency_key = 'rollback-expired-claim'), 'retryable_failed', 'expired claim returns to retryable state');
select ok((select next_attempt_at > now() from reporting_private.report_deliveries where idempotency_key = 'rollback-expired-claim'), 'expired claim follows bounded retry backoff');

insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, attempt_count, claim_token, lease_owner, lease_expires_at, idempotency_key
) values
  ('weekly', 'employee_self', '2026-10-05 00:00:00+05:30', '2026-10-12 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 1, '20000000-0000-4000-8000-000000000002', 'test-worker', now() + interval '5 minutes', 'rollback-retry-result'),
  ('weekly', 'employee_self', '2026-09-28 00:00:00+05:30', '2026-10-05 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 5, '20000000-0000-4000-8000-000000000003', 'test-worker', now() + interval '5 minutes', 'rollback-max-attempt-result'),
  ('weekly', 'employee_self', '2026-09-14 00:00:00+05:30', '2026-09-21 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 2, '20000000-0000-4000-8000-000000000005', 'test-worker', now() + interval '5 minutes', 'rollback-retry-attempt-2'),
  ('weekly', 'employee_self', '2026-09-07 00:00:00+05:30', '2026-09-14 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 3, '20000000-0000-4000-8000-000000000006', 'test-worker', now() + interval '5 minutes', 'rollback-retry-attempt-3'),
  ('weekly', 'employee_self', '2026-08-31 00:00:00+05:30', '2026-09-07 00:00:00+05:30', '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 4, '20000000-0000-4000-8000-000000000007', 'test-worker', now() + interval '5 minutes', 'rollback-retry-attempt-4');
insert into reporting_private.report_delivery_attempts(delivery_id, attempt_number)
select delivery_id, attempt_count from reporting_private.report_deliveries where idempotency_key in ('rollback-retry-result', 'rollback-max-attempt-result', 'rollback-retry-attempt-2', 'rollback-retry-attempt-3', 'rollback-retry-attempt-4');
select set_config('phase4e.retry_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-result'), true);
select set_config('phase4e.retry_claim_token', (select claim_token::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-result'), true);
select set_config('phase4e.max_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key = 'rollback-max-attempt-result'), true);
select set_config('phase4e.max_claim_token', (select claim_token::text from reporting_private.report_deliveries where idempotency_key = 'rollback-max-attempt-result'), true);
select set_config('phase4e.retry2_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-2'), true);
select set_config('phase4e.retry2_claim_token', (select claim_token::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-2'), true);
select set_config('phase4e.retry3_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-3'), true);
select set_config('phase4e.retry3_claim_token', (select claim_token::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-3'), true);
select set_config('phase4e.retry4_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-4'), true);
select set_config('phase4e.retry4_claim_token', (select claim_token::text from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-4'), true);
set local role report_worker;
select set_config('phase4e.retry_status', reporting_private.record_delivery_result(current_setting('phase4e.retry_delivery_id')::uuid, current_setting('phase4e.retry_claim_token')::uuid, 'retryable', null, 'TEMP_FAILURE', null)::text, true);
select set_config('phase4e.max_attempt_status', reporting_private.record_delivery_result(current_setting('phase4e.max_delivery_id')::uuid, current_setting('phase4e.max_claim_token')::uuid, 'retryable', null, 'RETRY_LIMIT', null)::text, true);
select set_config('phase4e.retry2_status', reporting_private.record_delivery_result(current_setting('phase4e.retry2_delivery_id')::uuid, current_setting('phase4e.retry2_claim_token')::uuid, 'retryable', null, 'TEMP_FAILURE', null)::text, true);
select set_config('phase4e.retry3_status', reporting_private.record_delivery_result(current_setting('phase4e.retry3_delivery_id')::uuid, current_setting('phase4e.retry3_claim_token')::uuid, 'retryable', null, 'TEMP_FAILURE', null)::text, true);
select set_config('phase4e.retry4_status', reporting_private.record_delivery_result(current_setting('phase4e.retry4_delivery_id')::uuid, current_setting('phase4e.retry4_claim_token')::uuid, 'retryable', null, 'TEMP_FAILURE', null)::text, true);
reset role;
select is(current_setting('phase4e.retry_status'), 'retryable_failed', 'retryable failure schedules another attempt');
select ok((select next_attempt_at > now() from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-result'), 'retry uses a future backoff time');
select is(current_setting('phase4e.max_attempt_status'), 'permanent_failed', 'retry limit transitions to permanent failure');
select is(current_setting('phase4e.retry2_status'), 'retryable_failed', 'second attempt remains eligible for retry');
select is(current_setting('phase4e.retry3_status'), 'retryable_failed', 'third attempt remains eligible for retry');
select is(current_setting('phase4e.retry4_status'), 'retryable_failed', 'fourth attempt remains eligible for retry');
select ok((select abs(extract(epoch from (next_attempt_at - updated_at)) - 60) < 5 from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-result'), 'first retry uses one-minute backoff');
select ok((select abs(extract(epoch from (next_attempt_at - updated_at)) - 300) < 5 from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-2'), 'second retry uses five-minute backoff');
select ok((select abs(extract(epoch from (next_attempt_at - updated_at)) - 900) < 5 from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-3'), 'third retry uses fifteen-minute backoff');
select ok((select abs(extract(epoch from (next_attempt_at - updated_at)) - 3600) < 5 from reporting_private.report_deliveries where idempotency_key = 'rollback-retry-attempt-4'), 'fourth retry uses sixty-minute backoff');

insert into reporting_private.report_deliveries (
  report_type, delivery_scope, period_start, period_end, recipient_profile_id,
  recipient_email_snapshot, delivery_status, attempt_count, claim_token, lease_owner, lease_expires_at, idempotency_key
) values (
  'weekly', 'employee_self', '2026-09-21 00:00:00+05:30', '2026-09-28 00:00:00+05:30',
  '10000000-0000-4000-8000-000000000003', 'test-active-one@example.invalid', 'processing', 0,
  '20000000-0000-4000-8000-000000000004', 'test-worker', now() + interval '5 minutes', 'rollback-smtp-guard'
);
select set_config('phase4e.smtp_delivery_id', (select delivery_id::text from reporting_private.report_deliveries where idempotency_key='rollback-smtp-guard'), true);
set local role report_worker;
select set_config('phase4e.smtp_attempt_count', (select count(*)::text from reporting_private.begin_smtp_attempt(current_setting('phase4e.smtp_delivery_id')::uuid, '20000000-0000-4000-8000-000000000004')), true);
select set_config('phase4e.smtp_result', reporting_private.record_delivery_result(current_setting('phase4e.smtp_delivery_id')::uuid, '20000000-0000-4000-8000-000000000004', 'accepted', 'test-provider-id', null, 250)::text, true);
select set_config('phase4e.smtp_released', reporting_private.release_smtp_guard(current_setting('phase4e.smtp_delivery_id')::uuid, '20000000-0000-4000-8000-000000000004')::text, true);
reset role;
select is(current_setting('phase4e.smtp_attempt_count')::integer, 1, 'SMTP guard revalidates claim and starts one attempt');
select is(current_setting('phase4e.smtp_result'), 'sent', 'accepted SMTP result marks delivery sent');
select ok(current_setting('phase4e.smtp_released')::boolean, 'SMTP guard releases after the result is recorded');

set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
select is((select count(*)::integer from public.attendance_sessions), 1, 'existing attendance RLS still limits employees to their own rows');
select ok(not has_function_privilege('authenticated', 'public.record_attendance(public.attendance_action,double precision,double precision,double precision,timestamp with time zone)', 'execute'), 'legacy attendance RPC is revoked from authenticated users');
reset role;

select * from finish();
rollback;
