begin;
create extension if not exists pgtap with schema extensions;
select plan(11);
select set_config('phase4i2.metric_period_start',
  (date_trunc('week', now() at time zone 'Asia/Kolkata')::date - 21)::text, true);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('30000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'phase4i2-test-metric-admin@example.invalid', '', now(), now(), now()),
  ('30000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'phase4i2-test-metric-active@example.invalid', '', now(), now(), now()),
  ('30000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'phase4i2-test-metric-inactive@example.invalid', '', now(), now(), now());

insert into public.profiles(id, full_name, email, role, is_active)
values
  ('30000000-0000-4000-8000-000000000001', 'Phase4I2 metric admin', 'phase4i2-test-metric-admin@example.invalid', 'admin', true);
set local role authenticated;
select set_config('request.jwt.claim.sub', '30000000-0000-4000-8000-000000000001', true);
select is(public.change_designated_admin('30000000-0000-4000-8000-000000000001', 'phase4i2 metric regression'), 1::bigint, 'synthetic admin is designated through the audited RPC');
reset role;

insert into public.profiles(id, full_name, email, role, is_active)
values
  ('30000000-0000-4000-8000-000000000002', 'Phase4I2 metric active employee', 'phase4i2-test-metric-active@example.invalid', 'employee', true),
  ('30000000-0000-4000-8000-000000000003', 'Phase4I2 metric inactive employee', 'phase4i2-test-metric-inactive@example.invalid', 'employee', false);

select is(reporting_private.enqueue_period('weekly', current_setting('phase4i2.metric_period_start')::date, current_setting('phase4i2.metric_period_start')::date + 7), 3, 'new employee and admin ledger inserts are all counted');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata')), 3, 'first enqueue creates one row per employee plus the designated admin');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata') and delivery_scope = 'employee_self'), 2, 'first enqueue creates both employee rows');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata') and delivery_scope = 'admin_team'), 1, 'first enqueue creates exactly one designated admin row');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata') and ((recipient_profile_id = '30000000-0000-4000-8000-000000000003' and delivery_status = 'suppressed' and suppression_reason = 'inactive_approval_missing') or (recipient_profile_id <> '30000000-0000-4000-8000-000000000003' and delivery_status = 'pending'))), 3, 'initial eligibility states are correct');

select is(reporting_private.enqueue_period('weekly', current_setting('phase4i2.metric_period_start')::date, current_setting('phase4i2.metric_period_start')::date + 7), 3, 'conflict updates count employee and admin rows even when state is unchanged');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata')), 3, 'conflict updates do not duplicate rows');
select is((select count(*)::integer from reporting_private.report_deliveries where period_start = (current_setting('phase4i2.metric_period_start')::date::timestamp at time zone 'Asia/Kolkata') and ((recipient_profile_id = '30000000-0000-4000-8000-000000000003' and delivery_status = 'suppressed' and suppression_reason = 'inactive_approval_missing') or (recipient_profile_id <> '30000000-0000-4000-8000-000000000003' and delivery_status = 'pending'))), 3, 'conflict upserts preserve unchanged business state');

select set_config('phase4i2.metric_first_reconcile', (select delivery_rows_touched::text from reporting_private.reconcile_due_periods()), true);
select is(current_setting('phase4i2.metric_first_reconcile')::integer,
  (select count(*)::integer from reporting_private.report_deliveries),
  'first reconciliation metric equals inserted due-period ledger rows');
select set_config('phase4i2.metric_repeat_reconcile', (select delivery_rows_touched::text from reporting_private.reconcile_due_periods()), true);
select is(current_setting('phase4i2.metric_repeat_reconcile')::integer,
  (select count(*)::integer from reporting_private.report_deliveries),
  'repeated reconciliation counts each upserted due-period row without duplicates');

select * from finish();
rollback;
