-- Isolated report delivery claim. This RPC can claim only the caller-supplied
-- delivery UUID; it never scans or modifies any other queue row.
create function reporting_private.claim_delivery_by_id(
  p_delivery_id uuid,
  p_lease_seconds integer
)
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
  v_allowed boolean := false;
  v_token uuid;
begin
  if p_delivery_id is null then
    raise exception 'A delivery ID is required' using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 60 or p_lease_seconds > 1800 then
    raise exception 'Lease must be between 60 and 1800 seconds' using errcode = '22023';
  end if;

  select d.* into v_delivery
    from reporting_private.report_deliveries d
   where d.delivery_id = p_delivery_id
     and d.delivery_status in ('pending', 'retryable_failed')
     and d.next_attempt_at <= clock_timestamp()
     and d.attempt_count < 5
   for update skip locked;

  if not found then
    return;
  end if;

  perform reporting_private.set_report_context(v_delivery.recipient_profile_id, false);
  select p.role, p.is_active, p.email
    into v_role, v_active, v_email
    from public.profiles p
   where p.id = v_delivery.recipient_profile_id;

  if v_delivery.delivery_scope = 'employee_self' then
    v_allowed := coalesce(
      v_role = 'employee' and (
        v_active is true
        or reporting_private.has_current_inactive_approval(v_delivery.recipient_profile_id, v_email)
      ),
      false
    );
  elsif v_delivery.delivery_scope = 'admin_team' then
    v_allowed := coalesce(
      reporting_private.is_designated_admin(v_delivery.recipient_profile_id),
      false
    );
  end if;

  if not coalesce(v_allowed, false) then
    update reporting_private.report_deliveries
       set delivery_status = 'suppressed',
           suppression_reason = case
             when v_delivery.delivery_scope = 'employee_self' then 'recipient_not_eligible'
             else 'admin_designation_invalid' end,
           updated_at = clock_timestamp(),
           claim_token = null,
           lease_owner = null,
           lease_expires_at = null
     where delivery_id = p_delivery_id;
    return;
  end if;

  v_token := gen_random_uuid();
  update reporting_private.report_deliveries d
     set delivery_status = 'processing',
         claim_token = v_token,
         lease_owner = pg_backend_pid()::text,
         lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
         updated_at = clock_timestamp(),
         suppression_reason = null
   where d.delivery_id = p_delivery_id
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
end;
$$;

alter function reporting_private.claim_delivery_by_id(uuid, integer) owner to report_api_owner;
revoke all on function reporting_private.claim_delivery_by_id(uuid, integer) from public, anon, authenticated;
grant execute on function reporting_private.claim_delivery_by_id(uuid, integer) to report_worker;
