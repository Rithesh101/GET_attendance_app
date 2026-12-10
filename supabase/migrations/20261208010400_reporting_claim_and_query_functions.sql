grant create on schema public to report_api_owner;

create function reporting_private.has_current_inactive_approval(p_profile_id uuid, p_email text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, reporting_private
as $$
  select exists (
    select 1
      from reporting_private.inactive_email_approval_grants g
     where g.employee_profile_id = p_profile_id
       and g.approved_email = p_email
       and exists (
         select 1 from reporting_private.inactive_email_approval_events e
          where e.grant_id = g.grant_id and e.action = 'granted'
       )
       and not exists (
         select 1 from reporting_private.inactive_email_approval_events e
          where e.grant_id = g.grant_id and e.action = 'revoked'
       )
  )
$$;
alter function reporting_private.has_current_inactive_approval(uuid, text) owner to report_api_owner;

create function reporting_private.enqueue_period(
  p_report_type reporting_private.report_type,
  p_period_start_date date,
  p_period_end_date date,
  p_authorization_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_start timestamptz := p_period_start_date::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := p_period_end_date::timestamp at time zone 'Asia/Kolkata';
  v_admin_id uuid;
  v_person record;
  v_eligible boolean;
  v_status reporting_private.delivery_status;
  v_reason text;
  v_key text;
  v_count integer := 0;
begin
  if v_start >= v_end then raise exception 'Invalid reporting period' using errcode = '22023'; end if;
  if not (
    (p_report_type = 'weekly' and extract(isodow from p_period_start_date) = 1 and p_period_end_date = p_period_start_date + 7)
    or
    (p_report_type = 'monthly' and p_period_start_date = date_trunc('month', p_period_start_date)::date
      and p_period_end_date = (p_period_start_date + interval '1 month')::date)
  ) then
    raise exception 'Period dates do not match the requested report type' using errcode = '22023';
  end if;

  perform reporting_private.set_report_context(null, true);
  for v_person in
    select p.id, p.email, p.is_active
      from public.profiles p
     where p.role = 'employee'
     order by p.id
  loop
    v_eligible := v_person.is_active or reporting_private.has_current_inactive_approval(v_person.id, v_person.email);
    v_status := case when v_eligible then 'pending'::reporting_private.delivery_status else 'suppressed'::reporting_private.delivery_status end;
    v_reason := case when v_eligible then null else 'inactive_approval_missing' end;
    v_key := p_report_type::text || '|employee_self|' || v_person.id::text || '|' || p_period_start_date::text || '|' || p_period_end_date::text;
    insert into reporting_private.report_deliveries (
      report_type, delivery_scope, period_start, period_end, recipient_profile_id,
      recipient_email_snapshot, delivery_status, idempotency_key, suppression_reason, authorization_id
    ) values (
      p_report_type, 'employee_self', v_start, v_end, v_person.id,
      v_person.email, v_status, v_key, v_reason, p_authorization_id
    )
    on conflict (report_type, delivery_scope, period_start, period_end, recipient_profile_id)
    do update set
      recipient_email_snapshot = case
        when reporting_private.report_deliveries.delivery_status in ('pending', 'retryable_failed', 'suppressed')
          then excluded.recipient_email_snapshot else reporting_private.report_deliveries.recipient_email_snapshot end,
      delivery_status = case
        when reporting_private.report_deliveries.delivery_status in ('pending', 'retryable_failed')
             and excluded.delivery_status = 'suppressed' then 'suppressed'::reporting_private.delivery_status
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and excluded.delivery_status = 'pending'
             and reporting_private.report_deliveries.suppression_reason in
               ('inactive_approval_missing', 'approval_revoked', 'email_changed')
          then 'pending'::reporting_private.delivery_status
        else reporting_private.report_deliveries.delivery_status end,
      suppression_reason = case
        when excluded.delivery_status = 'suppressed'
             and reporting_private.report_deliveries.delivery_status in ('pending', 'retryable_failed')
          then excluded.suppression_reason
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and excluded.delivery_status = 'pending'
             and reporting_private.report_deliveries.suppression_reason in
               ('inactive_approval_missing', 'approval_revoked', 'email_changed')
          then null
        else reporting_private.report_deliveries.suppression_reason end,
      next_attempt_at = case
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and excluded.delivery_status = 'pending'
          then clock_timestamp() else reporting_private.report_deliveries.next_attempt_at end,
      authorization_id = coalesce(excluded.authorization_id, reporting_private.report_deliveries.authorization_id),
      updated_at = clock_timestamp();
    get diagnostics v_count = row_count;
  end loop;

  select c.profile_id into v_admin_id
    from reporting_private.designated_admin_config c where c.singleton = true;
  if v_admin_id is null or not reporting_private.is_designated_admin(v_admin_id) then
    raise exception 'Designated admin configuration is missing or invalid' using errcode = '42501';
  end if;
  perform reporting_private.set_report_context(v_admin_id, false);
  select p.email into v_person from public.profiles p where p.id = v_admin_id;
  if not found then raise exception 'Designated admin profile is unavailable' using errcode = '42501'; end if;
  v_key := p_report_type::text || '|admin_team|' || v_admin_id::text || '|' || p_period_start_date::text || '|' || p_period_end_date::text;
  insert into reporting_private.report_deliveries (
    report_type, delivery_scope, period_start, period_end, recipient_profile_id,
    recipient_email_snapshot, delivery_status, idempotency_key, authorization_id
  ) values (
    p_report_type, 'admin_team', v_start, v_end, v_admin_id,
    v_person.email, 'pending', v_key, p_authorization_id
  )
  on conflict (report_type, delivery_scope, period_start, period_end, recipient_profile_id)
  do update set
    recipient_email_snapshot = case
      when reporting_private.report_deliveries.delivery_status in ('pending', 'retryable_failed', 'suppressed')
        then excluded.recipient_email_snapshot else reporting_private.report_deliveries.recipient_email_snapshot end,
    delivery_status = case
      when reporting_private.report_deliveries.delivery_status = 'suppressed'
           and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed', 'email_changed')
        then 'pending'::reporting_private.delivery_status
      else reporting_private.report_deliveries.delivery_status end,
    suppression_reason = case
      when reporting_private.report_deliveries.delivery_status = 'suppressed'
           and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed', 'email_changed')
        then null else reporting_private.report_deliveries.suppression_reason end,
    next_attempt_at = case
      when reporting_private.report_deliveries.delivery_status = 'suppressed'
           and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed', 'email_changed')
        then clock_timestamp() else reporting_private.report_deliveries.next_attempt_at end,
    authorization_id = coalesce(excluded.authorization_id, reporting_private.report_deliveries.authorization_id),
    updated_at = clock_timestamp();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
alter function reporting_private.enqueue_period(reporting_private.report_type, date, date, uuid) owner to report_api_owner;

create function reporting_private.reconcile_due_periods()
returns table(periods_reconciled integer, delivery_rows_touched integer)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_local timestamp;
  v_week_end date;
  v_month_end date;
  v_start date;
  v_end date;
  v_scheduled timestamptz;
  v_i integer;
  v_auth record;
  v_touched integer;
begin
  v_local := v_now at time zone 'Asia/Kolkata';
  v_week_end := date_trunc('week', v_local)::date;
  v_month_end := date_trunc('month', v_local)::date;
  periods_reconciled := 0;
  delivery_rows_touched := 0;

  for v_i in 0..4 loop
    v_end := v_week_end - (v_i * 7);
    v_start := v_end - 7;
    v_scheduled := (v_end::timestamp + time '09:30') at time zone 'Asia/Kolkata';
    if v_scheduled <= v_now and v_now < v_scheduled + interval '30 days' then
      delivery_rows_touched := delivery_rows_touched +
        reporting_private.enqueue_period('weekly', v_start, v_end, null);
      periods_reconciled := periods_reconciled + 1;
    end if;
  end loop;

  for v_i in 0..1 loop
    v_end := (v_month_end - (v_i || ' months')::interval)::date;
    v_start := (v_end - interval '1 month')::date;
    v_scheduled := (v_end::timestamp + time '09:30') at time zone 'Asia/Kolkata';
    if v_scheduled <= v_now and v_now < v_scheduled + interval '30 days' then
      delivery_rows_touched := delivery_rows_touched +
        reporting_private.enqueue_period('monthly', v_start, v_end, null);
      periods_reconciled := periods_reconciled + 1;
    end if;
  end loop;

  for v_auth in
    select a.* from reporting_private.historical_period_authorizations a
     where a.consumed_at is null and a.period_end <= v_now
     order by a.period_end, a.authorization_id
     for update
  loop
    delivery_rows_touched := delivery_rows_touched +
      reporting_private.enqueue_period(v_auth.report_type, v_auth.period_start_date, v_auth.period_end_date, v_auth.authorization_id);
    update reporting_private.historical_period_authorizations
       set consumed_at = clock_timestamp()
     where authorization_id = v_auth.authorization_id;
    periods_reconciled := periods_reconciled + 1;
  end loop;
  return next;
end;
$$;
alter function reporting_private.reconcile_due_periods() owner to report_api_owner;

create function reporting_private.authorize_historical_period(
  p_report_type reporting_private.report_type,
  p_period_start date,
  p_period_end date,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public, auth
as $$
declare
  v_actor uuid := reporting_private.current_actor_id();
  v_start timestamptz;
  v_end timestamptz;
  v_due timestamptz;
  v_id uuid;
begin
  if v_actor is null or not reporting_private.is_designated_admin(v_actor) then
    raise exception 'Only the designated active admin may authorize historical reports' using errcode = '42501';
  end if;
  if nullif(trim(p_reason), '') is null then raise exception 'A reason is required' using errcode = '22023'; end if;
  if not (
    (p_report_type = 'weekly' and extract(isodow from p_period_start) = 1 and p_period_end = p_period_start + 7)
    or
    (p_report_type = 'monthly' and p_period_start = date_trunc('month', p_period_start)::date
      and p_period_end = (p_period_start + interval '1 month')::date)
  ) then
    raise exception 'Period dates do not match the requested report type' using errcode = '22023';
  end if;
  v_start := p_period_start::timestamp at time zone 'Asia/Kolkata';
  v_end := p_period_end::timestamp at time zone 'Asia/Kolkata';
  v_due := (p_period_end::timestamp + time '09:30') at time zone 'Asia/Kolkata';
  if v_end > clock_timestamp() or clock_timestamp() < v_due + interval '30 days' then
    raise exception 'Only complete periods older than 30 days require manual authorization' using errcode = '22023';
  end if;
  insert into reporting_private.historical_period_authorizations (
    report_type, period_start_date, period_end_date, period_start, period_end, authorized_by, reason
  ) values (p_report_type, p_period_start, p_period_end, v_start, v_end, v_actor, p_reason)
  returning authorization_id into v_id;
  return v_id;
end;
$$;
alter function reporting_private.authorize_historical_period(reporting_private.report_type, date, date, text) owner to report_api_owner;

create function public.authorize_historical_period(p_report_type text, p_period_start date, p_period_end date, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, reporting_private
as $$
begin
  return reporting_private.authorize_historical_period(p_report_type::reporting_private.report_type, p_period_start, p_period_end, p_reason);
exception when invalid_text_representation then
  raise exception 'Report type must be weekly or monthly' using errcode = '22023';
end;
$$;
alter function public.authorize_historical_period(text, date, date, text) owner to report_api_owner;
revoke create on schema public from report_api_owner;

create function reporting_private.claim_next_delivery(p_lease_seconds integer)
returns table(
  claimed_delivery_id uuid,
  claim_token uuid,
  report_type reporting_private.report_type,
  delivery_scope reporting_private.delivery_scope,
  period_start timestamptz,
  period_end timestamptz,
  attempt_count integer,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_delivery reporting_private.report_deliveries%rowtype;
  v_role public.app_role;
  v_active boolean;
  v_email text;
  v_allowed boolean;
  v_token uuid;
begin
  if p_lease_seconds is null or p_lease_seconds < 60 or p_lease_seconds > 1800 then
    raise exception 'Lease must be between 60 and 1800 seconds' using errcode = '22023';
  end if;
  for v_delivery in
    select d.* from reporting_private.report_deliveries d
     where d.delivery_status in ('pending', 'retryable_failed')
       and d.next_attempt_at <= clock_timestamp()
       and d.attempt_count < 5
     order by d.next_attempt_at, d.created_at, d.delivery_id
     for update skip locked
  loop
    v_allowed := false;
    perform reporting_private.set_report_context(v_delivery.recipient_profile_id, false);
    select p.role, p.is_active, p.email into v_role, v_active, v_email
      from public.profiles p where p.id = v_delivery.recipient_profile_id;
    if v_delivery.delivery_scope = 'employee_self' then
      v_allowed := v_role = 'employee' and (
        v_active is true or reporting_private.has_current_inactive_approval(v_delivery.recipient_profile_id, v_email)
      );
    else
      v_allowed := reporting_private.is_designated_admin(v_delivery.recipient_profile_id);
    end if;
    if not v_allowed then
      update reporting_private.report_deliveries
         set delivery_status = 'suppressed',
             suppression_reason = case
               when v_delivery.delivery_scope = 'employee_self' then 'recipient_not_eligible'
               else 'admin_designation_invalid' end,
             updated_at = clock_timestamp(), claim_token = null, lease_owner = null, lease_expires_at = null
       where delivery_id = v_delivery.delivery_id;
      continue;
    end if;
    v_token := gen_random_uuid();
    update reporting_private.report_deliveries d
       set delivery_status = 'processing', claim_token = v_token,
           lease_owner = pg_backend_pid()::text,
           lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
           updated_at = clock_timestamp(), suppression_reason = null
     where d.delivery_id = v_delivery.delivery_id
     returning d.* into v_delivery;
    claimed_delivery_id := v_delivery.delivery_id;
    claim_token := v_token;
    report_type := v_delivery.report_type;
    delivery_scope := v_delivery.delivery_scope;
    period_start := v_delivery.period_start;
    period_end := v_delivery.period_end;
    attempt_count := v_delivery.attempt_count;
    lease_expires_at := v_delivery.lease_expires_at;
    return next;
    return;
  end loop;
  return;
end;
$$;
alter function reporting_private.claim_next_delivery(integer) owner to report_api_owner;

create function reporting_private.validate_claimed_recipient(p_delivery_id uuid, p_claim_token uuid)
returns table(
  is_allowed boolean,
  resolved_profile_id uuid,
  resolved_email text,
  display_name text,
  report_type reporting_private.report_type,
  delivery_scope reporting_private.delivery_scope,
  period_start timestamptz,
  period_end timestamptz,
  denial_code text
)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_delivery reporting_private.report_deliveries%rowtype;
  v_role public.app_role;
  v_active boolean;
  v_email text;
  v_name text;
  v_ok boolean := false;
  v_denial text;
begin
  select d.* into v_delivery
    from reporting_private.report_deliveries d
   where d.delivery_id = p_delivery_id
     and d.claim_token = p_claim_token
     and d.delivery_status = 'processing'
     and d.lease_expires_at > clock_timestamp();
  if not found then raise exception 'Claim is invalid, expired, or no longer processing' using errcode = '42501'; end if;
  perform reporting_private.set_report_context(v_delivery.recipient_profile_id, false);
  select p.role, p.is_active, p.email, p.full_name
    into v_role, v_active, v_email, v_name
    from public.profiles p where p.id = v_delivery.recipient_profile_id;
  if not found then
    v_denial := 'recipient_missing';
  elsif v_delivery.delivery_scope = 'employee_self' then
    if v_role <> 'employee' then
      v_denial := 'recipient_role_changed';
    elsif v_active is true or reporting_private.has_current_inactive_approval(v_delivery.recipient_profile_id, v_email) then
      v_ok := true;
    else
      v_denial := 'inactive_approval_missing_or_mismatched';
    end if;
  elsif reporting_private.is_designated_admin(v_delivery.recipient_profile_id) then
    v_ok := true;
  else
    v_denial := 'admin_designation_invalid';
  end if;
  return query select v_ok, v_delivery.recipient_profile_id, case when v_ok then v_email else null end,
    case when v_ok then v_name else null end, v_delivery.report_type, v_delivery.delivery_scope,
    v_delivery.period_start, v_delivery.period_end, v_denial;
end;
$$;
alter function reporting_private.validate_claimed_recipient(uuid, uuid) owner to report_api_owner;

create function reporting_private.fetch_claimed_employee_rows(p_delivery_id uuid, p_claim_token uuid)
returns table(attendance_id uuid, punch_in_at timestamptz, punch_out_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v record;
begin
  select * into v from reporting_private.validate_claimed_recipient(p_delivery_id, p_claim_token);
  if not v.is_allowed or v.delivery_scope <> 'employee_self' then
    raise exception 'Employee report claim is not authorized' using errcode = '42501';
  end if;
  perform reporting_private.set_report_context(v.resolved_profile_id, false);
  return query
    select a.id, a.punch_in_at, a.punch_out_at
      from public.attendance_sessions a
     where a.employee_id = v.resolved_profile_id
       and a.punch_in_at >= v.period_start and a.punch_in_at < v.period_end
     order by a.punch_in_at, a.id;
end;
$$;
alter function reporting_private.fetch_claimed_employee_rows(uuid, uuid) owner to report_api_owner;

create function reporting_private.fetch_claimed_admin_rows(p_delivery_id uuid, p_claim_token uuid)
returns table(attendance_id uuid, employee_profile_id uuid, employee_name text, punch_in_at timestamptz, punch_out_at timestamptz)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v record;
begin
  select * into v from reporting_private.validate_claimed_recipient(p_delivery_id, p_claim_token);
  if not v.is_allowed or v.delivery_scope <> 'admin_team' then
    raise exception 'Team report claim is not authorized' using errcode = '42501';
  end if;
  perform reporting_private.set_report_context(null, true);
  return query
    select a.id, a.employee_id, p.full_name, a.punch_in_at, a.punch_out_at
      from public.attendance_sessions a
      join public.profiles p on p.id = a.employee_id
     where a.punch_in_at >= v.period_start and a.punch_in_at < v.period_end
     order by a.punch_in_at, a.id;
end;
$$;
alter function reporting_private.fetch_claimed_admin_rows(uuid, uuid) owner to report_api_owner;


