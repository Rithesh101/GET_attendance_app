-- Dedicated connection identity for the employee-admin Edge Function. It has
-- no direct table rights; this migration explicitly grants the scoped API.
-- Effective function access, including inherited PUBLIC grants, is audited
-- separately before deployment.
create role employee_admin_executor
  login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant connect on database postgres to employee_admin_executor;
grant usage on schema public to employee_admin_executor;
revoke all on all tables in schema public from employee_admin_executor;
revoke all on all sequences in schema public from employee_admin_executor;

-- Scoped profile API for the employee-admin Edge Function. The session role
-- check makes service_role and browser callers fail even if grants drift.
create or replace function public.employee_admin_profile_api(
  p_operation text,
  p_actor_id uuid,
  p_target_id uuid default null,
  p_email text default null,
  p_full_name text default null,
  p_department text default null,
  p_invitation_id uuid default null
)
returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,auth as $$
declare
  v_actor_role public.app_role;
  v_actor_active boolean;
  v_target_role public.app_role;
  v_target_active boolean;
  v_profile public.profiles%rowtype;
  v_invite public.employee_invitations%rowtype;
  v_auth_email text;
  v_confirmed timestamptz;
  v_meta_invite text;
  v_rows jsonb;
begin
  if session_user<>'employee_admin_executor' then
    raise exception 'Employee administration executor identity required' using errcode='42501';
  end if;
  if p_actor_id is null or p_operation not in ('actor','directory','target','email_lookup','reconcile_invitation','accept_invitation','update_admin_profile','admin_recipients') then
    raise exception 'Invalid employee profile operation' using errcode='22023';
  end if;
  select role,is_active into v_actor_role,v_actor_active from public.profiles where id=p_actor_id;
  -- New invitees have no active profile yet. Their acceptance branch below
  -- separately binds the caller to a pending, unexpired, email-verified invite.
  if p_operation<>'accept_invitation' and (not found or v_actor_active is distinct from true) then
    raise exception 'An active employee profile is required' using errcode='42501';
  end if;

  if p_operation='actor' then
    return (select jsonb_build_object('id',id,'role',role,'is_active',is_active)
      from public.profiles where id=p_actor_id);
  elsif p_operation in ('directory','email_lookup','reconcile_invitation','update_admin_profile') then
    if v_actor_role is distinct from 'admin' then
      raise exception 'Administrator access required' using errcode='42501';
    end if;
  end if;

  if p_operation='directory' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'full_name',full_name,'email',email,
      'department',department,'role',role,'is_active',is_active) order by full_name),'[]'::jsonb)
      into v_rows from public.profiles;
    return v_rows;
  elsif p_operation='admin_recipients' then
    select coalesce(jsonb_agg(email),'[]'::jsonb) into v_rows from public.profiles
      where role='admin' and is_active and nullif(trim(email),'') is not null;
    return v_rows;
  elsif p_operation='email_lookup' then
    if nullif(trim(p_email),'') is null then raise exception 'Email is required' using errcode='22023'; end if;
    select jsonb_build_object('id',id,'email',email) into v_rows from public.profiles
      where lower(email)=lower(trim(p_email)) limit 1;
    return v_rows;
  elsif p_operation='target' then
    if p_target_id is null or (p_actor_id<>p_target_id and v_actor_role<>'admin') then
      raise exception 'Profile access denied' using errcode='42501';
    end if;
    select jsonb_build_object('id',id,'full_name',full_name,'email',email,'role',role,'is_active',is_active)
      into v_rows from public.profiles where id=p_target_id;
    return v_rows;
  elsif p_operation='reconcile_invitation' then
    if p_target_id is null or p_invitation_id is null then raise exception 'Invitation and Auth user are required' using errcode='22023'; end if;
    select * into v_invite from public.employee_invitations where id=p_invitation_id for update;
    if not found or v_invite.auth_user_id is distinct from p_target_id
      or v_invite.invitation_status not in ('inviting','pending') then
      raise exception 'Invitation cannot be reconciled' using errcode='42501';
    end if;
    select lower(email),email_confirmed_at,raw_user_meta_data->>'invitation_id'
      into v_auth_email,v_confirmed,v_meta_invite from auth.users where id=p_target_id;
    if not found or v_auth_email<>lower(v_invite.email) or v_meta_invite<>v_invite.id::text then
      raise exception 'Auth account does not match the invitation' using errcode='42501';
    end if;
    if exists(select 1 from public.profiles where lower(email)=lower(v_invite.email) and id<>p_target_id) then
      raise exception 'Email is already assigned to another profile' using errcode='23505';
    end if;
    select * into v_profile from public.profiles where id=p_target_id for update;
    if found then
      if v_profile.role<>'employee' or lower(v_profile.email)<>lower(v_invite.email) then
        raise exception 'Auth account conflicts with an existing profile' using errcode='23505';
      end if;
      if not v_profile.is_active then
        update public.profiles set full_name=v_invite.full_name,department=v_invite.department
          where id=p_target_id returning * into v_profile;
      end if;
    else
      insert into public.profiles(id,email,full_name,department,role,is_active)
        values(p_target_id,v_invite.email,v_invite.full_name,v_invite.department,'employee',false)
        returning * into v_profile;
      insert into public.employee_admin_audit(actor_profile_id,target_profile_id,invitation_id,event_type)
        values(p_actor_id,p_target_id,p_invitation_id,'employee_profile_created_from_invitation');
    end if;
    return jsonb_build_object('id',v_profile.id,'email',v_profile.email,'role',v_profile.role,'is_active',v_profile.is_active);
  elsif p_operation='accept_invitation' then
    if p_target_id is distinct from p_actor_id or p_invitation_id is null
      or nullif(trim(p_full_name),'') is null or length(trim(p_full_name))>120
      or length(coalesce(p_department,''))>120 then
      raise exception 'Invalid invitation acceptance details' using errcode='22023';
    end if;
    select * into v_invite from public.employee_invitations where id=p_invitation_id for update;
    if not found or v_invite.auth_user_id is distinct from p_actor_id or v_invite.invitation_status<>'pending'
      or v_invite.expires_at is null or v_invite.expires_at<=clock_timestamp() then
      raise exception 'Invitation is invalid, expired, or already used' using errcode='42501';
    end if;
    select lower(email),email_confirmed_at,raw_user_meta_data->>'invitation_id'
      into v_auth_email,v_confirmed,v_meta_invite from auth.users where id=p_actor_id;
    if not found or v_confirmed is null or v_auth_email<>lower(v_invite.email) or v_meta_invite<>v_invite.id::text then
      raise exception 'Confirmed Auth email does not match the invitation' using errcode='42501';
    end if;
    select * into v_profile from public.profiles where id=p_actor_id for update;
    if found and (v_profile.role<>'employee' or lower(v_profile.email)<>lower(v_invite.email)) then
      raise exception 'Invitation cannot create or activate an administrator profile' using errcode='42501';
    end if;
    if not found then
      insert into public.profiles(id,email,full_name,department,role,is_active)
        values(p_actor_id,v_invite.email,p_full_name,coalesce(p_department,''),'employee',true);
    else
      update public.profiles set full_name=p_full_name,department=coalesce(p_department,''),is_active=true
        where id=p_actor_id and role='employee';
      if not found then raise exception 'Employee profile could not be activated' using errcode='42501'; end if;
    end if;
    update public.employee_invitations set invitation_status='accepted',accepted_at=clock_timestamp(),updated_at=clock_timestamp()
      where id=p_invitation_id and invitation_status='pending';
    if not found then raise exception 'Invitation acceptance was concurrently completed' using errcode='40001'; end if;
    insert into public.employee_admin_audit(actor_profile_id,target_profile_id,invitation_id,event_type)
      values(p_actor_id,p_actor_id,p_invitation_id,'invitation_accepted');
    return jsonb_build_object('success',true);
  elsif p_operation='update_admin_profile' then
    if p_target_id is null or nullif(trim(p_full_name),'') is null or length(trim(p_full_name))>120
      or length(coalesce(p_department,''))>120 then raise exception 'Invalid profile fields' using errcode='22023'; end if;
    update public.profiles set full_name=trim(p_full_name),department=coalesce(p_department,'')
      where id=p_target_id returning * into v_profile;
    if not found then raise exception 'Employee profile not found' using errcode='22023'; end if;
    insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type)
      values(p_actor_id,p_target_id,'employee_profile_updated');
    return jsonb_build_object('id',v_profile.id,'full_name',v_profile.full_name,'department',v_profile.department);
  end if;
  raise exception 'Unsupported employee profile operation' using errcode='22023';
end $$;

revoke all on function public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid) to employee_admin_executor;

-- Reassert least privilege if a prior local setup granted table rights.
revoke select,insert,update,delete,truncate,references,trigger on public.profiles from service_role;

-- Reject non-admins before they can contend on the shared administrator lock.
create or replace function public.admin_change_employee_role(
  p_target_profile_id uuid,p_new_role public.app_role,p_reason text,p_replacement_admin_id uuid default null)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or public.current_app_role()<>'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  perform public.admin_change_employee_role_unlocked(p_target_profile_id,p_new_role,p_reason,p_replacement_admin_id);
end $$;
revoke all on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) from public,anon;
grant execute on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) to authenticated;

create or replace function public.admin_set_employee_active(
  p_target_profile_id uuid,p_active boolean,p_reason text,p_replacement_admin_id uuid default null)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or public.current_app_role()<>'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  perform pg_catalog.pg_advisory_xact_lock(991100,pg_catalog.hashtext(p_target_profile_id::text));
  perform public.admin_set_employee_active_unlocked(p_target_profile_id,p_active,p_reason,p_replacement_admin_id);
end $$;
revoke all on function public.admin_set_employee_active(uuid,boolean,text,uuid) from public,anon;
grant execute on function public.admin_set_employee_active(uuid,boolean,text,uuid) to authenticated;
