create type reporting_private.report_type as enum ('weekly', 'monthly');
create type reporting_private.delivery_scope as enum ('employee_self', 'admin_team');
create type reporting_private.delivery_status as enum (
  'pending', 'processing', 'sent', 'retryable_failed', 'permanent_failed', 'suppressed'
);
create type reporting_private.smtp_result as enum ('accepted', 'retryable', 'permanent');

create table reporting_private.historical_period_authorizations (
  authorization_id uuid primary key default gen_random_uuid(),
  report_type reporting_private.report_type not null,
  period_start_date date not null,
  period_end_date date not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  authorized_by uuid not null references public.profiles(id) on delete restrict,
  authorized_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(trim(reason)) > 0),
  consumed_at timestamptz,
  constraint valid_authorized_period check (period_start < period_end and period_start_date < period_end_date),
  constraint unique_authorized_period unique (report_type, period_start, period_end)
);

create table reporting_private.report_deliveries (
  delivery_id uuid primary key default gen_random_uuid(),
  report_type reporting_private.report_type not null,
  delivery_scope reporting_private.delivery_scope not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  recipient_profile_id uuid not null references public.profiles(id) on delete restrict,
  recipient_email_snapshot text not null,
  delivery_status reporting_private.delivery_status not null default 'pending',
  attempt_count integer not null default 0 check (attempt_count >= 0),
  idempotency_key text not null unique,
  claim_token uuid,
  lease_owner text,
  lease_expires_at timestamptz,
  next_attempt_at timestamptz not null default clock_timestamp(),
  provider_message_id text,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[A-Z0-9_:-]{1,64}$'),
  suppression_reason text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  attempted_at timestamptz,
  send_started_at timestamptz,
  sent_at timestamptz,
  authorization_id uuid references reporting_private.historical_period_authorizations(authorization_id) on delete restrict,
  constraint valid_delivery_period check (period_start < period_end),
  constraint unique_delivery_period unique
    (report_type, delivery_scope, period_start, period_end, recipient_profile_id),
  constraint lease_fields_consistent check (
    (delivery_status = 'processing' and claim_token is not null and lease_owner is not null and lease_expires_at is not null)
    or delivery_status <> 'processing'
  ),
  constraint sent_timestamp_consistent check (
    (delivery_status = 'sent' and sent_at is not null) or delivery_status <> 'sent'
  )
);

create table reporting_private.report_delivery_attempts (
  attempt_id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references reporting_private.report_deliveries(delivery_id) on delete restrict,
  attempt_number integer not null check (attempt_number > 0),
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  result reporting_private.smtp_result,
  smtp_status_code integer check (smtp_status_code is null or smtp_status_code between 100 and 599),
  provider_message_id text,
  error_code text check (error_code is null or error_code ~ '^[A-Z0-9_:-]{1,64}$'),
  unique (delivery_id, attempt_number)
);

create index report_deliveries_claim_idx
  on reporting_private.report_deliveries(delivery_status, next_attempt_at, created_at)
  where delivery_status in ('pending', 'retryable_failed');
create index report_deliveries_expired_lease_idx
  on reporting_private.report_deliveries(lease_expires_at)
  where delivery_status = 'processing';
create index report_deliveries_profile_idx
  on reporting_private.report_deliveries(recipient_profile_id, report_type, period_start desc);

alter table reporting_private.historical_period_authorizations enable row level security;
alter table reporting_private.report_deliveries enable row level security;
alter table reporting_private.report_delivery_attempts enable row level security;
create policy report_api_historical_authorizations_all
  on reporting_private.historical_period_authorizations to report_api_owner
  using (true) with check (true);
create policy report_api_deliveries_all
  on reporting_private.report_deliveries to report_api_owner
  using (true) with check (true);
create policy report_api_delivery_attempts_all
  on reporting_private.report_delivery_attempts to report_api_owner
  using (true) with check (true);
grant select, insert, update, delete on reporting_private.historical_period_authorizations to report_api_owner;
grant select, insert, update, delete on reporting_private.report_deliveries to report_api_owner;
grant select, insert, update, delete on reporting_private.report_delivery_attempts to report_api_owner;

