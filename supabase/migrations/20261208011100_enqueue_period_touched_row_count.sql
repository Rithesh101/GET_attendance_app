-- Count every employee and admin ledger row affected by enqueue_period so
-- reconcile_due_periods can report an accurate delivery_rows_touched metric.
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
  v_start timestamptz := p_period_start_date::timestamp at time zone 'Asia/Kolkata';
  v_end timestamptz := p_period_end_date::timestamp at time zone 'Asia/Kolkata';
  v_admin_id uuid;
  v_person record;
  v_eligible boolean;
  v_status reporting_private.delivery_status;
  v_reason text;
  v_key text;
  v_count integer := 0;
  v_rows_changed integer := 0;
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
    get diagnostics v_rows_changed = row_count;
    v_count := v_count + v_rows_changed;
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
  get diagnostics v_rows_changed = row_count;
  return v_count + v_rows_changed;
end;
$$;

alter function reporting_private.enqueue_period(reporting_private.report_type, date, date, uuid) owner to report_api_owner;
