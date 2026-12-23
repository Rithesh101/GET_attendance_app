-- Serialize role/activation changes across different target rows. The inner
-- routines retain their server-side checks and audit behavior.
alter function public.admin_change_employee_role(uuid,public.app_role,text,uuid)
  rename to admin_change_employee_role_unlocked;
revoke all on function public.admin_change_employee_role_unlocked(uuid,public.app_role,text,uuid)
  from public,anon,authenticated;
create function public.admin_change_employee_role(
  p_target_profile_id uuid,p_new_role public.app_role,p_reason text,p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform pg_advisory_xact_lock(772001,1);
  perform public.admin_change_employee_role_unlocked(p_target_profile_id,p_new_role,p_reason,p_replacement_admin_id);
end;
$$;
revoke all on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) from public,anon;
grant execute on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) to authenticated;

alter function public.admin_set_employee_active(uuid,boolean,text,uuid)
  rename to admin_set_employee_active_unlocked;
revoke all on function public.admin_set_employee_active_unlocked(uuid,boolean,text,uuid)
  from public,anon,authenticated;
create function public.admin_set_employee_active(
  p_target_profile_id uuid,p_active boolean,p_reason text,p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform pg_advisory_xact_lock(772001,1);
  perform public.admin_set_employee_active_unlocked(p_target_profile_id,p_active,p_reason,p_replacement_admin_id);
end;
$$;
revoke all on function public.admin_set_employee_active(uuid,boolean,text,uuid) from public,anon;
grant execute on function public.admin_set_employee_active(uuid,boolean,text,uuid) to authenticated;

create function public.get_designated_admin_profile_id()
returns uuid language plpgsql stable security definer
set search_path=pg_catalog,public,reporting_private as $$
declare v_id uuid;
begin
  if auth.uid() is null or public.current_app_role() <> 'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  select profile_id into v_id from reporting_private.designated_admin_config where singleton=true;
  return v_id;
end;
$$;
revoke all on function public.get_designated_admin_profile_id() from public,anon;
grant execute on function public.get_designated_admin_profile_id() to authenticated;

-- Auth email is authoritative only after Supabase confirms it. Synchronize the
-- verified value and retain the reporting approval/suppression safeguards.
create function public.sync_verified_profile_email(p_profile_id uuid,p_verified_email text)
returns void language plpgsql security definer
set search_path=pg_catalog,public,auth,reporting_private as $$
declare v_auth_email text; v_confirmed_at timestamptz; v_old_email text;
begin
  if p_profile_id is null or nullif(trim(p_verified_email),'') is null then
    raise exception 'Verified user and email are required' using errcode='22023';
  end if;
  select lower(email),email_confirmed_at into v_auth_email,v_confirmed_at
    from auth.users where id=p_profile_id;
  if not found or v_confirmed_at is null or v_auth_email<>lower(trim(p_verified_email)) then
    raise exception 'Supabase Auth has not verified this email address' using errcode='42501';
  end if;
  select email into v_old_email from public.profiles where id=p_profile_id for update;
  if not found then raise exception 'Employee profile not found'; end if;
  if lower(v_old_email)=v_auth_email then return; end if;
  update public.profiles set email=trim(p_verified_email) where id=p_profile_id;
  insert into reporting_private.inactive_email_approval_events(grant_id,action,actor_profile_id,actor_db_role,reason)
    select g.grant_id,'revoked',p_profile_id,'auth_verified_email_sync','Auth email verified; report recipient synchronized'
      from reporting_private.inactive_email_approval_grants g
     where g.employee_profile_id=p_profile_id
       and not exists(select 1 from reporting_private.inactive_email_approval_events e where e.grant_id=g.grant_id and e.action='revoked');
  update reporting_private.report_deliveries set delivery_status='suppressed',suppression_reason='email_changed',
    claim_token=null,lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
    where recipient_profile_id=p_profile_id and delivery_status in ('pending','retryable_failed');
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
    values(p_profile_id,p_profile_id,'employee_email_verified_and_synchronized','Supabase Auth email confirmation');
end;
$$;
revoke all on function public.sync_verified_profile_email(uuid,text) from public,anon,authenticated;
grant execute on function public.sync_verified_profile_email(uuid,text) to service_role;
