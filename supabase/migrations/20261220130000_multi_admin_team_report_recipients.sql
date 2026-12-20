-- Allow every active administrator to receive independent team-report deliveries.
-- The designated-admin configuration remains the authority for sensitive control-plane actions.

create or replace function reporting_private.enqueue_period(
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
  v_person record;
  v_eligible boolean;
  v_status reporting_private.delivery_status;
  v_reason text;
  v_key text;
  v_count integer := 0;
  v_rows integer := 0;
  v_admin_email text;
  v_start timestamptz := p_period_start_date::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := p_period_end_date::timestamp at time zone 'Asia/Kolkata';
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

  -- Employee delivery remains self-only, with the existing inactive-email approval gate.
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
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end loop;

  -- One independent idempotent admin_team delivery for every active admin.
  perform reporting_private.set_report_context(null, true);
  for v_person in
    select p.id
      from public.profiles p
     where p.role = 'admin' and p.is_active is true
     order by p.id
  loop
    perform reporting_private.set_report_context(v_person.id, false);
    select p.email into v_admin_email
      from public.profiles p where p.id = v_person.id;
    if not found or nullif(trim(v_admin_email), '') is null then
      raise exception 'Active administrator profile has no deliverable email' using errcode = '42501';
    end if;
    v_key := p_report_type::text || '|admin_team|' || v_person.id::text || '|' || p_period_start_date::text || '|' || p_period_end_date::text;
    insert into reporting_private.report_deliveries (
      report_type, delivery_scope, period_start, period_end, recipient_profile_id,
      recipient_email_snapshot, delivery_status, idempotency_key, authorization_id
    ) values (
      p_report_type, 'admin_team', v_start, v_end, v_person.id,
      v_admin_email, 'pending', v_key, p_authorization_id
    )
    on conflict (report_type, delivery_scope, period_start, period_end, recipient_profile_id)
    do update set
      recipient_email_snapshot = case
        when reporting_private.report_deliveries.delivery_status in ('pending', 'retryable_failed', 'suppressed')
          then excluded.recipient_email_snapshot else reporting_private.report_deliveries.recipient_email_snapshot end,
      delivery_status = case
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and reporting_private.report_deliveries.suppression_reason in
               ('admin_designation_changed', 'admin_role_or_status_changed', 'email_changed')
          then 'pending'::reporting_private.delivery_status
        else reporting_private.report_deliveries.delivery_status end,
      suppression_reason = case
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and reporting_private.report_deliveries.suppression_reason in
               ('admin_designation_changed', 'admin_role_or_status_changed', 'email_changed')
          then null else reporting_private.report_deliveries.suppression_reason end,
      next_attempt_at = case
        when reporting_private.report_deliveries.delivery_status = 'suppressed'
             and reporting_private.report_deliveries.suppression_reason in
               ('admin_designation_changed', 'admin_role_or_status_changed', 'email_changed')
          then clock_timestamp() else reporting_private.report_deliveries.next_attempt_at end,
      authorization_id = coalesce(excluded.authorization_id, reporting_private.report_deliveries.authorization_id),
      updated_at = clock_timestamp();
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end loop;

  return v_count;
end;
$$;

create or replace function reporting_private.claim_next_delivery(p_lease_seconds integer)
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
      v_allowed := v_role = 'admin' and v_active is true;
    end if;
    if not v_allowed then
      update reporting_private.report_deliveries
         set delivery_status = 'suppressed',
             suppression_reason = case
               when v_delivery.delivery_scope = 'employee_self' then 'recipient_not_eligible'
               else 'admin_role_or_status_changed' end,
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

create or replace function reporting_private.validate_claimed_recipient(p_delivery_id uuid, p_claim_token uuid)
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
  elsif v_role = 'admin' and v_active is true then
    v_ok := true;
  else
    v_denial := 'admin_role_or_status_changed';
  end if;
  return query select v_ok, v_delivery.recipient_profile_id, case when v_ok then v_email else null end,
    case when v_ok then v_name else null end, v_delivery.report_type, v_delivery.delivery_scope,
    v_delivery.period_start, v_delivery.period_end, v_denial;
end;
$$;

comment on function reporting_private.enqueue_period(reporting_private.report_type,date,date,uuid)
  is 'Enqueues self-only employee reports and one independent team report per active administrator; designated-admin authorization remains separate.';
