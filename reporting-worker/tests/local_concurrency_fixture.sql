-- Minimal admin-only fixture for local_concurrency.py. Apply only in its
-- disposable database clone; dropping that clone is the deterministic cleanup.
begin;
insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values ('41000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'phase4i2-test-concurrency-admin@example.invalid', '', now(), now(), now());
insert into public.profiles(id, full_name, email, department, role, is_active)
values ('41000000-0000-4000-8000-000000000001', 'Phase4I2 TEST concurrency admin', 'phase4i2-test-concurrency-admin@example.invalid', 'phase4i2-test', 'admin', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '41000000-0000-4000-8000-000000000001', true);
select public.change_designated_admin('41000000-0000-4000-8000-000000000001', 'phase4i2 synthetic concurrency fixture');
reset role;

select reporting_private.enqueue_period(
  'weekly',
  (date_trunc('week', now() at time zone 'Asia/Kolkata')::date - 14),
  (date_trunc('week', now() at time zone 'Asia/Kolkata')::date - 7)
);
commit;
