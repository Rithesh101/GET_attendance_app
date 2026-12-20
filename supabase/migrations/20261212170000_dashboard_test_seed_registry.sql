-- Staging-only registry for synthetic dashboard test data.
-- This migration creates bookkeeping only; it does not create users or attendance rows.
-- Apply ONLY to the get-attendance-staging Supabase project.

begin;

create schema if not exists dashboard_test_private;
revoke all on schema dashboard_test_private from public, anon, authenticated;
grant usage on schema dashboard_test_private to service_role;

create table if not exists dashboard_test_private.seed_runs (
  id uuid primary key default gen_random_uuid(),
  run_key text not null unique,
  purpose text not null default 'dashboard_validation',
  status text not null default 'created'
    check (status in ('created', 'seeding', 'seeded', 'cleanup_pending', 'sessions_cleaned', 'cleaned', 'failed')),
  created_at timestamptz not null default now(),
  cleaned_at timestamptz,
  notes text,
  constraint seed_runs_run_key_format check (run_key ~ '^dashboard-demo-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}$')
);

-- Deliberately no FK to auth.users or public.profiles: the registry must not
-- prevent removal of disposable identities after a successful cleanup.
create table if not exists dashboard_test_private.seed_run_users (
  batch_id uuid not null references dashboard_test_private.seed_runs(id) on delete cascade,
  auth_user_id uuid not null,
  profile_id uuid,
  email text not null,
  created_at timestamptz not null default now(),
  primary key (batch_id, auth_user_id),
  unique (batch_id, profile_id)
);

-- Deliberately no FK to public.attendance_sessions: sessions can be deleted
-- while the registry retains the exact IDs needed for an auditable cleanup.
create table if not exists dashboard_test_private.seed_run_sessions (
  batch_id uuid not null references dashboard_test_private.seed_runs(id) on delete cascade,
  session_id uuid not null,
  employee_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (batch_id, session_id)
);

alter table dashboard_test_private.seed_runs enable row level security;
alter table dashboard_test_private.seed_run_users enable row level security;
alter table dashboard_test_private.seed_run_sessions enable row level security;

-- No policies are created: ordinary application roles have no access.
revoke all on all tables in schema dashboard_test_private from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema dashboard_test_private to service_role;

commit;
