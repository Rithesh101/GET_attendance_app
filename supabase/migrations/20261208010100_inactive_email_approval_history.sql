create table reporting_private.inactive_email_approval_grants (
  grant_id uuid primary key default gen_random_uuid(),
  employee_profile_id uuid not null references public.profiles(id) on delete restrict,
  approved_email text not null check (length(trim(approved_email)) > 3),
  granted_by uuid not null references public.profiles(id) on delete restrict,
  granted_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(trim(reason)) > 0)
);

create table reporting_private.inactive_email_approval_events (
  event_id uuid primary key default gen_random_uuid(),
  grant_id uuid not null references reporting_private.inactive_email_approval_grants(grant_id) on delete restrict,
  action text not null check (action in ('granted', 'revoked')),
  actor_profile_id uuid references public.profiles(id) on delete restrict,
  actor_db_role text not null,
  occurred_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(trim(reason)) > 0)
);

create index inactive_approval_profile_idx
  on reporting_private.inactive_email_approval_grants(employee_profile_id, granted_at desc);
create index inactive_approval_event_grant_idx
  on reporting_private.inactive_email_approval_events(grant_id, occurred_at desc);

alter table reporting_private.inactive_email_approval_grants enable row level security;
alter table reporting_private.inactive_email_approval_events enable row level security;
create policy report_api_approval_grants_all
  on reporting_private.inactive_email_approval_grants to report_api_owner
  using (true) with check (true);
create policy report_api_approval_events_all
  on reporting_private.inactive_email_approval_events to report_api_owner
  using (true) with check (true);
grant select, insert, update, delete on reporting_private.inactive_email_approval_grants to report_api_owner;
grant select, insert, update, delete on reporting_private.inactive_email_approval_events to report_api_owner;

