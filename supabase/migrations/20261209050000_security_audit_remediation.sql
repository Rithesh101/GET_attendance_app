-- Phase 4K.6 forward-only security corrections. Existing rows are preserved.

-- The old RPC accepts an arbitrary email and must never be a profile-email
-- write path. Verified changes continue through sync_verified_profile_email.
revoke all on function public.change_profile_email(uuid,text,text)
  from public, anon, authenticated, service_role;
revoke all on function reporting_private.change_profile_email(uuid,text,text)
  from public, anon, authenticated, service_role;

-- Every designation/role/activation transaction takes the same lock before
-- touching profile/config rows. Reentrant acquisition by the admin wrappers
-- is safe and ensures direct designated-admin calls follow the same order.
create or replace function reporting_private.change_designated_admin(p_new_profile_id uuid,p_reason text)
returns bigint language plpgsql security definer
set search_path=pg_catalog,reporting_private,public,auth as $$
declare
  v_actor uuid:=reporting_private.current_actor_id(); v_old uuid; v_role public.app_role;
  v_active boolean; v_count integer; v_version bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  if v_actor is null or p_new_profile_id is null or nullif(trim(p_reason),'') is null then
    raise exception 'Authorized actor, target profile, and reason are required' using errcode='22023';
  end if;
  if not reporting_private.is_designated_admin(v_actor) then
    perform reporting_private.set_report_context(v_actor,true);
    select role,is_active into v_role,v_active from public.profiles where id=v_actor;
    select count(*) into v_count from public.profiles where role='admin' and is_active;
    if v_count<>1 or v_role<>'admin' or v_active is distinct from true then
      raise exception 'Only the sole active admin may bootstrap the designation' using errcode='42501';
    end if;
  end if;
  perform reporting_private.set_report_context(p_new_profile_id,false);
  select role,is_active into v_role,v_active from public.profiles where id=p_new_profile_id;
  if not found or v_role is distinct from 'admin' or v_active is distinct from true then
    raise exception 'Designated recipient must be an active admin profile' using errcode='22023';
  end if;
  select profile_id,version into v_old,v_version from reporting_private.designated_admin_config where singleton for update;
  v_version:=coalesce(v_version,0)+1;
  insert into reporting_private.designated_admin_config(singleton,profile_id,changed_by,changed_at,version)
    values(true,p_new_profile_id,v_actor,clock_timestamp(),v_version)
  on conflict(singleton) do update set profile_id=excluded.profile_id,changed_by=excluded.changed_by,
    changed_at=excluded.changed_at,version=excluded.version;
  insert into reporting_private.designated_admin_audit(old_profile_id,new_profile_id,actor_profile_id,actor_db_role,reason)
    values(v_old,p_new_profile_id,v_actor,session_user,trim(p_reason));
  return v_version;
end $$;

-- Replace the public wrapper so direct designation updates acquire the shared
-- lock before the internal revalidation above.
create or replace function public.change_designated_admin(p_new_profile_id uuid,p_reason text)
returns bigint language plpgsql security definer
set search_path=pg_catalog,reporting_private as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  return reporting_private.change_designated_admin(p_new_profile_id,p_reason);
end $$;
alter function public.change_designated_admin(uuid,text) owner to report_api_owner;
revoke all on function public.change_designated_admin(uuid,text) from public,anon;
grant execute on function public.change_designated_admin(uuid,text) to authenticated;

-- Auth-confirmed email synchronization joins the same recipient lock as SMTP,
-- so an in-flight send finishes before the new address becomes authoritative.
create or replace function public.sync_verified_profile_email(p_profile_id uuid,p_verified_email text)
returns void language plpgsql security definer
set search_path=pg_catalog,public,auth,reporting_private as $$
declare v_auth_email text; v_confirmed_at timestamptz; v_old_email text;
begin
  if p_profile_id is null or nullif(trim(p_verified_email),'') is null then
    raise exception 'Verified user and email are required' using errcode='22023';
  end if;
  select lower(email),email_confirmed_at into v_auth_email,v_confirmed_at from auth.users where id=p_profile_id;
  if not found or v_confirmed_at is null or v_auth_email<>lower(trim(p_verified_email)) then
    raise exception 'Supabase Auth has not verified this email address' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(991100,pg_catalog.hashtext(p_profile_id::text));
  select email into v_old_email from public.profiles where id=p_profile_id for update;
  if not found then raise exception 'Employee profile not found'; end if;
  if lower(v_old_email)=v_auth_email then return; end if;
  update public.profiles set email=trim(p_verified_email) where id=p_profile_id;
  insert into reporting_private.inactive_email_approval_events(grant_id,action,actor_profile_id,actor_db_role,reason)
    select g.grant_id,'revoked',p_profile_id,'auth_verified_email_sync','Auth email verified; report recipient synchronized'
      from reporting_private.inactive_email_approval_grants g where g.employee_profile_id=p_profile_id
      and not exists(select 1 from reporting_private.inactive_email_approval_events e where e.grant_id=g.grant_id and e.action='revoked');
  update reporting_private.report_deliveries set delivery_status='suppressed',suppression_reason='email_changed',
    claim_token=null,lease_owner=null,lease_expires_at=null,updated_at=clock_timestamp()
    where recipient_profile_id=p_profile_id and delivery_status in ('pending','retryable_failed');
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
    values(p_profile_id,p_profile_id,'employee_email_verified_and_synchronized','Supabase Auth email confirmation');
end $$;
revoke all on function public.sync_verified_profile_email(uuid,text) from public,anon,authenticated;
grant execute on function public.sync_verified_profile_email(uuid,text) to service_role;

-- Serialize SMTP delivery and deactivation/email changes on the same
-- per-recipient lock. The order is shared admin lock, recipient lock, rows.
create or replace function public.admin_set_employee_active(
  p_target_profile_id uuid,p_active boolean,p_reason text,p_replacement_admin_id uuid default null)
returns void language plpgsql security definer
set search_path=pg_catalog,public as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  perform pg_catalog.pg_advisory_xact_lock(991100,pg_catalog.hashtext(p_target_profile_id::text));
  perform public.admin_set_employee_active_unlocked(p_target_profile_id,p_active,p_reason,p_replacement_admin_id);
end $$;
revoke all on function public.admin_set_employee_active(uuid,boolean,text,uuid) from public,anon;
grant execute on function public.admin_set_employee_active(uuid,boolean,text,uuid) to authenticated;

-- Remove mutation and TRUNCATE grants from the append-only audit table,
-- including elevated application roles. Its owning database role remains the
-- only administrative escape hatch. Invitation DML is retained for the
-- current server workflow, but TRUNCATE is explicitly denied.
revoke update,delete,truncate,references,trigger on public.employee_admin_audit
  from public,anon,authenticated,service_role;
revoke truncate on public.employee_invitations from public,anon,authenticated,service_role;
grant select,insert on public.employee_admin_audit to service_role;
grant select,insert,update on public.employee_invitations to service_role;

-- Keep a database-side record when a request is rate limited, then report the
-- rejection to the Edge Function without raising inside this transaction.
create or replace function public.device_server_issue_challenge(p_user uuid,p_kind text,p_action public.attendance_action default null)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,public,device_private,extensions as $$
declare d device_private.employee_devices%rowtype; cid uuid:=gen_random_uuid();
  ch text:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
begin
 if not exists(select 1 from public.profiles where id=p_user and is_active) then raise exception 'Active employee account required'; end if;
 if (select count(*) from device_private.security_audit where employee_id=p_user and event_type='auth_failed' and created_at>now()-interval '15 minutes')>=8 then
  insert into device_private.security_audit(employee_id,event_type,detail)
    values(p_user,'rate_limited','Attendance verification temporarily throttled');
  return jsonb_build_object('rejected','rate_limited');
 end if;
 if p_kind='registration' then
  if exists(select 1 from device_private.employee_devices where employee_id=p_user and status='PENDING_APPROVAL') then raise exception 'A device registration is already pending'; end if;
  insert into device_private.registration_challenges(id,employee_id,challenge,expires_at) values(cid,p_user,ch,now()+interval '5 minutes');
  if exists(select 1 from device_private.employee_devices where employee_id=p_user and status='ACTIVE') then
   insert into device_private.security_audit(employee_id,event_type,detail) values(p_user,'replacement_request','Employee started a replacement-device enrollment');
  end if;
  return jsonb_build_object('id',cid,'challenge',ch);
 elsif p_kind='attendance' then
  select * into d from device_private.employee_devices where employee_id=p_user and status='ACTIVE' for update;
  if not found then raise exception 'No approved active device'; end if;
  insert into device_private.attendance_challenges(id,employee_id,device_id,action,challenge,expires_at) values(cid,p_user,d.id,p_action,ch,now()+interval '2 minutes');
  return jsonb_build_object('id',cid,'challenge',ch,'device_id',d.id,'credential_id',d.credential_id,'public_key',d.public_key,'counter',d.counter,'transports',d.transports);
 end if;
 raise exception 'Unsupported challenge type';
end $$;
revoke all on function public.device_server_issue_challenge(uuid,text,public.attendance_action) from public,anon,authenticated,service_role;
grant execute on function public.device_server_issue_challenge(uuid,text,public.attendance_action) to attendance_executor;

comment on role attendance_executor is
  'Attendance-commit authority for the isolated device-security Edge Function. Possession permits calling the protected attendance commit RPC; WebAuthn is verified by that server component, not independently by PostgreSQL.';
