-- Synthetic Phase 4I.2 fixture. Run only in a disposable clone of the local
-- Supabase database. Cleanup is by dropping that dedicated test database so
-- append-only approval history remains protected by its production triggers.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('40000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'phase4i2-test-admin@example.invalid', '', now(), now(), now());
insert into public.profiles(id, full_name, email, department, role, is_active)
values
  ('40000000-0000-4000-8000-000000000001', 'Phase4I2 TEST designated admin', 'phase4i2-test-admin@example.invalid', 'phase4i2-test', 'admin', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000001', true);
select public.change_designated_admin('40000000-0000-4000-8000-000000000001', 'phase4i2 synthetic local fixture');
reset role;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
  ('40000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'phase4i2-test-active@example.invalid', '', now(), now(), now()),
  ('40000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'phase4i2-test-inactive@example.invalid', '', now(), now(), now()),
  ('40000000-0000-4000-8000-000000000004', 'authenticated', 'authenticated', 'phase4i2-test-approved@example.invalid', '', now(), now(), now()),
  ('40000000-0000-4000-8000-000000000005', 'authenticated', 'authenticated', 'phase4i2-test-other-admin@example.invalid', '', now(), now(), now());

insert into public.profiles(id, full_name, email, department, role, is_active)
values
  ('40000000-0000-4000-8000-000000000002', E'\t=Fake, "Asha" & <Ops>', 'phase4i2-test-active@example.invalid', 'phase4i2-test', 'employee', true),
  ('40000000-0000-4000-8000-000000000003', 'Inactive unapproved', 'phase4i2-test-inactive@example.invalid', 'phase4i2-test', 'employee', false),
  ('40000000-0000-4000-8000-000000000004', 'Inactive approved', 'phase4i2-test-approved@example.invalid', 'phase4i2-test', 'employee', false),
  ('40000000-0000-4000-8000-000000000005', 'Phase4I2 TEST non-designated admin', 'phase4i2-test-other-admin@example.invalid', 'phase4i2-test', 'admin', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000001', true);
select public.grant_inactive_email_approval('40000000-0000-4000-8000-000000000004', 'phase4i2 synthetic local fixture');
reset role;

insert into public.attendance_sessions(employee_id, punch_in_at, punch_in_lat, punch_in_lng, punch_in_accuracy_m, punch_out_at, punch_out_lat, punch_out_lng, punch_out_accuracy_m)
values
  ('40000000-0000-4000-8000-000000000002', '2026-11-03 10:00:00+05:30', 77.123456, 12.123456, 5, '2026-11-03 18:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000002', '2026-11-16 10:00:00+05:30', 77.123456, 12.123456, 5, '2026-11-16 18:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000002', '2026-11-30 23:55:00+05:30', 77.123456, 12.123456, 5, '2026-12-01 00:15:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000003', '2026-11-12 09:00:00+05:30', 77.123456, 12.123456, 5, '2026-11-12 17:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000004', '2026-11-20 09:00:00+05:30', 77.123456, 12.123456, 5, '2026-11-20 17:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000002', '2026-12-02 09:00:00+05:30', 77.123456, 12.123456, 5, '2026-12-02 17:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000002', '2026-12-03 09:00:00+05:30', 77.123456, 12.123456, 5, '2026-12-03 17:00:00+05:30', 77.123456, 12.123456, 5),
  ('40000000-0000-4000-8000-000000000002', '2026-12-04 09:00:00+05:30', 77.123456, 12.123456, 5, null, null, null, null);

-- Keep the fixed-date integration fixture reproducible after the scheduler's
-- rolling 30-day enqueue window has passed these sample periods.
select reporting_private.enqueue_period('weekly', '2026-11-02', '2026-11-09', null);
select reporting_private.enqueue_period('weekly', '2026-11-30', '2026-12-07', null);
select reporting_private.enqueue_period('monthly', '2026-11-01', '2026-12-01', null);

commit;
