grant create on schema public to report_api_owner;

create function reporting_private.grant_inactive_email_approval(p_employee_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public, auth
as $$
declare
  v_actor uuid := reporting_private.current_actor_id();
  v_email text;
  v_role public.app_role;
  v_active boolean;
  v_grant_id uuid;
begin
  if v_actor is null or not reporting_private.is_designated_admin(v_actor) then
    raise exception 'Only the designated active admin may grant approval' using errcode = '42501';
  end if;
  if p_employee_id is null or nullif(trim(p_reason), '') is null then
    raise exception 'Employee profile and reason are required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(991100, pg_catalog.hashtext(p_employee_id::text));
  perform reporting_private.set_report_context(p_employee_id, false);
  select p.email, p.role, p.is_active into v_email, v_role, v_active
    from public.profiles p where p.id = p_employee_id;
  if not found or v_role <> 'employee' or v_active is distinct from false or nullif(v_email, '') is null then
    raise exception 'Approval is only for an inactive employee with a current email' using errcode = '22023';
  end if;
  insert into reporting_private.inactive_email_approval_events(grant_id, action, actor_profile_id, actor_db_role, reason)
  select g.grant_id, 'revoked', v_actor, session_user, 'superseded_by_new_approval'
    from reporting_private.inactive_email_approval_grants g
   where g.employee_profile_id = p_employee_id
     and not exists (select 1 from reporting_private.inactive_email_approval_events e where e.grant_id = g.grant_id and e.action = 'revoked');
  insert into reporting_private.inactive_email_approval_grants(employee_profile_id, approved_email, granted_by, reason)
    values (p_employee_id, v_email, v_actor, p_reason)
    returning grant_id into v_grant_id;
  insert into reporting_private.inactive_email_approval_events(grant_id, action, actor_profile_id, actor_db_role, reason)
    values (v_grant_id, 'granted', v_actor, session_user, p_reason);
  return v_grant_id;
end;
$$;
alter function reporting_private.grant_inactive_email_approval(uuid, text) owner to report_api_owner;

create function reporting_private.revoke_inactive_email_approval(p_employee_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public, auth
as $$
declare
  v_actor uuid := reporting_private.current_actor_id();
  v_count integer;
begin
  if v_actor is null or not reporting_private.is_designated_admin(v_actor) then
    raise exception 'Only the designated active admin may revoke approval' using errcode = '42501';
  end if;
  if p_employee_id is null or nullif(trim(p_reason), '') is null then
    raise exception 'Employee profile and reason are required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(991100, pg_catalog.hashtext(p_employee_id::text));
  insert into reporting_private.inactive_email_approval_events(grant_id, action, actor_profile_id, actor_db_role, reason)
  select g.grant_id, 'revoked', v_actor, session_user, p_reason
    from reporting_private.inactive_email_approval_grants g
   where g.employee_profile_id = p_employee_id
     and not exists (select 1 from reporting_private.inactive_email_approval_events e where e.grant_id = g.grant_id and e.action = 'revoked');
  get diagnostics v_count = row_count;
  update reporting_private.report_deliveries
     set delivery_status = 'suppressed', suppression_reason = 'approval_revoked',
         claim_token = null, lease_owner = null, lease_expires_at = null, updated_at = clock_timestamp()
   where recipient_profile_id = p_employee_id
     and delivery_scope = 'employee_self'
     and delivery_status in ('pending', 'retryable_failed');
  return v_count;
end;
$$;
alter function reporting_private.revoke_inactive_email_approval(uuid, text) owner to report_api_owner;

create function reporting_private.change_profile_email(p_employee_id uuid, p_new_email text, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public, auth
as $$
declare
  v_actor uuid := reporting_private.current_actor_id();
  v_active boolean;
  v_role public.app_role;
begin
  if v_actor is null or not reporting_private.is_designated_admin(v_actor) then
    raise exception 'Only the designated active admin may change a report email' using errcode = '42501';
  end if;
  if p_employee_id is null or nullif(trim(p_new_email), '') is null or nullif(trim(p_reason), '') is null then
    raise exception 'Profile, new email, and reason are required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(991100, pg_catalog.hashtext(p_employee_id::text));
  perform reporting_private.set_report_context(p_employee_id, false);
  select p.is_active, p.role into v_active, v_role from public.profiles p where p.id = p_employee_id;
  if not found then raise exception 'Profile does not exist' using errcode = '22023'; end if;
  update public.profiles set email = p_new_email where id = p_employee_id;
  insert into reporting_private.inactive_email_approval_events(grant_id, action, actor_profile_id, actor_db_role, reason)
  select g.grant_id, 'revoked', v_actor, session_user, 'profile_email_changed: ' || p_reason
    from reporting_private.inactive_email_approval_grants g
   where g.employee_profile_id = p_employee_id
     and not exists (select 1 from reporting_private.inactive_email_approval_events e where e.grant_id = g.grant_id and e.action = 'revoked');
  update reporting_private.report_deliveries
     set delivery_status = 'suppressed', suppression_reason = 'email_changed',
         claim_token = null, lease_owner = null, lease_expires_at = null, updated_at = clock_timestamp()
   where recipient_profile_id = p_employee_id
     and delivery_status in ('pending', 'retryable_failed');
end;
$$;
alter function reporting_private.change_profile_email(uuid, text, text) owner to report_api_owner;

create function public.grant_inactive_email_approval(p_employee_id uuid, p_reason text)
returns uuid
language sql
security definer
set search_path = pg_catalog, reporting_private
as $$ select reporting_private.grant_inactive_email_approval(p_employee_id, p_reason) $$;
alter function public.grant_inactive_email_approval(uuid, text) owner to report_api_owner;

create function public.revoke_inactive_email_approval(p_employee_id uuid, p_reason text)
returns integer
language sql
security definer
set search_path = pg_catalog, reporting_private
as $$ select reporting_private.revoke_inactive_email_approval(p_employee_id, p_reason) $$;
alter function public.revoke_inactive_email_approval(uuid, text) owner to report_api_owner;

create function public.change_profile_email(p_employee_id uuid, p_new_email text, p_reason text)
returns void
language sql
security definer
set search_path = pg_catalog, reporting_private
as $$ select reporting_private.change_profile_email(p_employee_id, p_new_email, p_reason) $$;
alter function public.change_profile_email(uuid, text, text) owner to report_api_owner;
revoke create on schema public from report_api_owner;

create function reporting_private.begin_smtp_attempt(p_delivery_id uuid, p_claim_token uuid)
returns table(to_email text, message_id text, attempt_number integer)
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_delivery reporting_private.report_deliveries%rowtype;
  v_validation record;
  v_lock_taken boolean := false;
begin
  select d.* into v_delivery
    from reporting_private.report_deliveries d
   where d.delivery_id = p_delivery_id and d.claim_token = p_claim_token
     and d.delivery_status = 'processing' and d.lease_expires_at > clock_timestamp();
  if not found then raise exception 'Claim is invalid or expired' using errcode = '42501'; end if;
  perform pg_catalog.pg_advisory_lock(991100, pg_catalog.hashtext(v_delivery.recipient_profile_id::text));
  v_lock_taken := true;
  select * into v_validation
    from reporting_private.validate_claimed_recipient(p_delivery_id, p_claim_token);
  if not v_validation.is_allowed then
    update reporting_private.report_deliveries
       set delivery_status = 'suppressed', suppression_reason = v_validation.denial_code,
           claim_token = null, lease_owner = null, lease_expires_at = null, updated_at = clock_timestamp()
     where delivery_id = p_delivery_id and claim_token = p_claim_token;
    perform pg_catalog.pg_advisory_unlock(991100, pg_catalog.hashtext(v_delivery.recipient_profile_id::text));
    v_lock_taken := false;
    return;
  end if;
  update reporting_private.report_deliveries
     set attempt_count = attempt_count + 1, attempted_at = clock_timestamp(),
         send_started_at = clock_timestamp(), updated_at = clock_timestamp()
   where delivery_id = p_delivery_id and claim_token = p_claim_token
   returning * into v_delivery;
  insert into reporting_private.report_delivery_attempts(delivery_id, attempt_number)
    values (p_delivery_id, v_delivery.attempt_count);
  to_email := v_validation.resolved_email;
  message_id := '<' || p_delivery_id::text || '@office-attendance.local>';
  attempt_number := v_delivery.attempt_count;
  return next;
exception when others then
  if v_lock_taken then
    perform pg_catalog.pg_advisory_unlock(991100, pg_catalog.hashtext(v_delivery.recipient_profile_id::text));
  end if;
  raise;
end;
$$;
alter function reporting_private.begin_smtp_attempt(uuid, uuid) owner to report_api_owner;

create function reporting_private.record_delivery_result(
  p_delivery_id uuid,
  p_claim_token uuid,
  p_result reporting_private.smtp_result,
  p_provider_message_id text,
  p_error_code text,
  p_smtp_status_code integer default null
)
returns reporting_private.delivery_status
language plpgsql
security definer
set search_path = pg_catalog, reporting_private
as $$
declare
  v_delivery reporting_private.report_deliveries%rowtype;
  v_status reporting_private.delivery_status;
  v_retry_interval interval;
begin
  if p_error_code is not null and p_error_code !~ '^[A-Z0-9_:-]{1,64}$' then
    raise exception 'Error code must be sanitized' using errcode = '22023';
  end if;
  if p_smtp_status_code is not null and p_smtp_status_code not between 100 and 599 then
    raise exception 'Invalid SMTP status code' using errcode = '22023';
  end if;
  select d.* into v_delivery from reporting_private.report_deliveries d
   where d.delivery_id = p_delivery_id and d.claim_token = p_claim_token and d.delivery_status = 'processing';
  if not found then raise exception 'Claim is invalid or no longer processing' using errcode = '42501'; end if;
  if p_result = 'accepted' then
    v_status := 'sent';
  elsif p_result = 'retryable' and v_delivery.attempt_count < 5 then
    v_status := 'retryable_failed';
  else
    v_status := 'permanent_failed';
  end if;
  v_retry_interval := case v_delivery.attempt_count
    when 1 then interval '1 minute'
    when 2 then interval '5 minutes'
    when 3 then interval '15 minutes'
    else interval '60 minutes'
  end;
  update reporting_private.report_deliveries
     set delivery_status = v_status,
         provider_message_id = case when p_result = 'accepted' then p_provider_message_id else provider_message_id end,
         sent_at = case when p_result = 'accepted' then clock_timestamp() else sent_at end,
         last_error_code = case when p_result = 'accepted' then null else p_error_code end,
         next_attempt_at = case when v_status = 'retryable_failed' then clock_timestamp() + v_retry_interval else next_attempt_at end,
         updated_at = clock_timestamp()
   where delivery_id = p_delivery_id;
  update reporting_private.report_delivery_attempts
     set finished_at = clock_timestamp(), result = p_result, smtp_status_code = p_smtp_status_code,
         provider_message_id = p_provider_message_id, error_code = p_error_code
   where delivery_id = p_delivery_id and attempt_number = v_delivery.attempt_count and finished_at is null;
  return v_status;
end;
$$;
alter function reporting_private.record_delivery_result(uuid, uuid, reporting_private.smtp_result, text, text, integer) owner to report_api_owner;

create function reporting_private.release_smtp_guard(p_delivery_id uuid, p_claim_token uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, reporting_private
as $$
declare
  v_profile_id uuid;
  v_unlocked boolean;
begin
  select d.recipient_profile_id into v_profile_id from reporting_private.report_deliveries d
   where d.delivery_id = p_delivery_id and d.claim_token = p_claim_token;
  if not found then return false; end if;
  v_unlocked := pg_catalog.pg_advisory_unlock(991100, pg_catalog.hashtext(v_profile_id::text));
  if v_unlocked then
    update reporting_private.report_deliveries
       set claim_token = null, lease_owner = null, lease_expires_at = null, updated_at = clock_timestamp()
     where delivery_id = p_delivery_id and claim_token = p_claim_token;
  end if;
  return v_unlocked;
end;
$$;
alter function reporting_private.release_smtp_guard(uuid, uuid) owner to report_api_owner;

create function reporting_private.recover_expired_claims()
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

