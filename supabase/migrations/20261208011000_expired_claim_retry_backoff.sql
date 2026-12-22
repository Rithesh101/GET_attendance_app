create or replace function reporting_private.recover_expired_claims()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, reporting_private
as $$
declare
  v_delivery record;
  v_count integer := 0;
  v_status reporting_private.delivery_status;
  v_retry_interval interval;
begin
  for v_delivery in
    select d.delivery_id, d.recipient_profile_id, d.attempt_count
      from reporting_private.report_deliveries d
     where d.delivery_status = 'processing' and d.lease_expires_at < clock_timestamp()
     order by d.lease_expires_at
     for update skip locked
  loop
    if not pg_catalog.pg_try_advisory_xact_lock(991100, pg_catalog.hashtext(v_delivery.recipient_profile_id::text)) then
      continue;
    end if;
    v_status := case when v_delivery.attempt_count >= 5 then 'permanent_failed'::reporting_private.delivery_status
                     else 'retryable_failed'::reporting_private.delivery_status end;
    v_retry_interval := case v_delivery.attempt_count
      when 0 then interval '1 minute'
      when 1 then interval '1 minute'
      when 2 then interval '5 minutes'
      when 3 then interval '15 minutes'
      else interval '60 minutes'
    end;
    update reporting_private.report_deliveries
       set delivery_status = v_status,
           last_error_code = 'LEASE_EXPIRED',
           next_attempt_at = case when v_status = 'retryable_failed'
             then clock_timestamp() + v_retry_interval else next_attempt_at end,
           claim_token = null, lease_owner = null, lease_expires_at = null,
           updated_at = clock_timestamp()
     where delivery_id = v_delivery.delivery_id and delivery_status = 'processing';
    update reporting_private.report_delivery_attempts
       set finished_at = coalesce(finished_at, clock_timestamp()),
           result = coalesce(result, 'retryable'::reporting_private.smtp_result),
           error_code = coalesce(error_code, 'LEASE_EXPIRED')
     where delivery_id = v_delivery.delivery_id and attempt_number = v_delivery.attempt_count;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
alter function reporting_private.recover_expired_claims() owner to report_api_owner;
