-- This narrow internal helper lets the already-authorized role/activation
-- RPC replace a designated admin in the same transaction as demotion. It is
-- not executable by browser or service roles.
create function reporting_private.change_designated_admin_for_role_change(
  p_actor uuid,p_new_profile_id uuid,p_reason text
)
returns void language plpgsql security definer
set search_path=pg_catalog,reporting_private,public as $$
declare v_old_profile_id uuid; v_version bigint; v_role public.app_role; v_active boolean; v_current_actor uuid;
begin
  v_current_actor:=reporting_private.current_actor_id();
  if p_actor is null or p_actor<>v_current_actor or p_new_profile_id is null or nullif(trim(p_reason),'') is null then
    raise exception 'Authorized administrator, replacement, and reason are required' using errcode='42501';
  end if;
  perform reporting_private.set_report_context(p_actor,false);
  select role,is_active into v_role,v_active from public.profiles where id=p_actor;
  if not found or v_role<>'admin' or v_active is distinct from true then raise exception 'Administrator access required' using errcode='42501'; end if;
  perform reporting_private.set_report_context(p_new_profile_id,false);
  select role,is_active into v_role,v_active from public.profiles where id=p_new_profile_id;
  if not found or v_role<>'admin' or v_active is distinct from true then
    raise exception 'Designated recipient must be an active administrator';
  end if;
  select profile_id,version into v_old_profile_id,v_version
    from reporting_private.designated_admin_config where singleton=true for update;
  if not found then raise exception 'Designated administrator configuration is missing'; end if;
  v_version:=v_version+1;
  update reporting_private.designated_admin_config set profile_id=p_new_profile_id,changed_by=p_actor,
    changed_at=clock_timestamp(),version=v_version where singleton=true;
  insert into reporting_private.designated_admin_audit(old_profile_id,new_profile_id,actor_profile_id,actor_db_role,reason)
    values(v_old_profile_id,p_new_profile_id,p_actor,session_user,trim(p_reason));
end;
$$;
alter function reporting_private.change_designated_admin_for_role_change(uuid,uuid,text) owner to report_api_owner;
revoke all on function reporting_private.change_designated_admin_for_role_change(uuid,uuid,text) from public,anon,authenticated,service_role,report_worker;
grant execute on function reporting_private.change_designated_admin_for_role_change(uuid,uuid,text) to postgres;

create or replace function public.admin_change_employee_role_unlocked(
  p_target_profile_id uuid,p_new_role public.app_role,p_reason text,p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer
set search_path=pg_catalog,public,reporting_private,device_private,auth as $$
declare
  v_actor uuid:=auth.uid(); v_old_role public.app_role; v_active boolean; v_admin_count integer;
  v_designated uuid; v_replacement_role public.app_role; v_replacement_active boolean;
begin
  if v_actor is null or public.current_app_role()<>'admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_target_profile_id is null or p_target_profile_id=v_actor or p_new_role is null
    or nullif(trim(p_reason),'') is null or length(trim(p_reason))>500 then
    raise exception 'A different target, valid role, and reason are required' using errcode='22023';
  end if;
  select role,is_active into v_old_role,v_active from public.profiles where id=p_target_profile_id for update;
  if not found or v_active is distinct from true then raise exception 'Target must be an active employee account'; end if;
  if v_old_role=p_new_role then raise exception 'The target already has that role'; end if;
  if p_new_role='employee' then
    if v_old_role<>'admin' then raise exception 'Only an administrator can be demoted'; end if;
    select count(*) into v_admin_count from public.profiles where role='admin' and is_active;
    if v_admin_count<=1 then raise exception 'The last active administrator cannot be demoted'; end if;
    select profile_id into v_designated from reporting_private.designated_admin_config where singleton=true for update;
    if v_designated=p_target_profile_id then
      if p_replacement_admin_id is null or p_replacement_admin_id=p_target_profile_id then raise exception 'Choose a replacement designated administrator before demotion'; end if;
      select role,is_active into v_replacement_role,v_replacement_active from public.profiles where id=p_replacement_admin_id for update;
      if not found or v_replacement_active is distinct from true then raise exception 'Replacement must be active'; end if;
      if v_replacement_role='employee' then
        update public.profiles set role='admin' where id=p_replacement_admin_id;
        insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
          values(v_actor,p_replacement_admin_id,'role_promoted_for_designated_admin_replacement',trim(p_reason));
      elsif v_replacement_role<>'admin' then raise exception 'Invalid replacement role'; end if;
      perform reporting_private.change_designated_admin_for_role_change(v_actor,p_replacement_admin_id,trim(p_reason));
    elsif p_replacement_admin_id is not null then raise exception 'A replacement is only valid when replacing the designated administrator'; end if;
  elsif p_new_role='admin' then
    if v_old_role<>'employee' or p_replacement_admin_id is not null then raise exception 'Only an active employee can be promoted'; end if;
  else raise exception 'Unsupported application role'; end if;
  update public.profiles set role=p_new_role where id=p_target_profile_id;
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason,event_data)
    values(v_actor,p_target_profile_id,case when p_new_role='admin' then 'role_promoted' else 'role_demoted' end,trim(p_reason),jsonb_build_object('old_role',v_old_role,'new_role',p_new_role));
end;
$$;

create or replace function public.admin_set_employee_active_unlocked(
  p_target_profile_id uuid,p_active boolean,p_reason text,p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer
set search_path=pg_catalog,public,reporting_private,device_private,auth as $$
declare
  v_actor uuid:=auth.uid(); v_role public.app_role; v_active boolean; v_admin_count integer;
  v_designated uuid; v_replacement_role public.app_role; v_replacement_active boolean;
begin
  if v_actor is null or public.current_app_role()<>'admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_target_profile_id is null or p_target_profile_id=v_actor or p_active is null
    or nullif(trim(p_reason),'') is null or length(trim(p_reason))>500 then
    raise exception 'A different target, active state, and reason are required' using errcode='22023';
  end if;
  select role,is_active into v_role,v_active from public.profiles where id=p_target_profile_id for update;
  if not found then raise exception 'Employee profile not found'; end if;
  if v_active=p_active then raise exception 'The employee already has that account state'; end if;
  if not p_active and v_role='admin' then
    select count(*) into v_admin_count from public.profiles where role='admin' and is_active;
    if v_admin_count<=1 then raise exception 'The last active administrator cannot be deactivated'; end if;
    select profile_id into v_designated from reporting_private.designated_admin_config where singleton=true for update;
    if v_designated=p_target_profile_id then
      if p_replacement_admin_id is null or p_replacement_admin_id=p_target_profile_id then raise exception 'Choose a different replacement designated administrator'; end if;
      select role,is_active into v_replacement_role,v_replacement_active from public.profiles where id=p_replacement_admin_id for update;
      if not found or v_replacement_active is distinct from true then raise exception 'Replacement must be active'; end if;
      if v_replacement_role='employee' then
        update public.profiles set role='admin' where id=p_replacement_admin_id;
        insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
          values(v_actor,p_replacement_admin_id,'role_promoted_for_designated_admin_replacement',trim(p_reason));
      elsif v_replacement_role<>'admin' then raise exception 'Invalid replacement role'; end if;
      perform reporting_private.change_designated_admin_for_role_change(v_actor,p_replacement_admin_id,trim(p_reason));
    elsif p_replacement_admin_id is not null then raise exception 'Replacement is only valid for a designated administrator'; end if;
  elsif p_replacement_admin_id is not null then raise exception 'Replacement is only valid when deactivating the designated administrator'; end if;
  update public.profiles set is_active=p_active where id=p_target_profile_id;
  if not p_active then
    with revoked as (
      update device_private.employee_devices set status='REVOKED',revoked_at=clock_timestamp(),revoked_by=v_actor,
        revocation_reason=left(trim(p_reason),500),updated_at=clock_timestamp()
       where employee_id=p_target_profile_id and status='ACTIVE' returning employee_id,id
    )
    insert into device_private.security_audit(employee_id,device_id,actor_id,event_type,detail)
      select employee_id,id,v_actor,'employee_deactivated','Administrator deactivated account and revoked device: '||left(trim(p_reason),300) from revoked;
  end if;
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
    values(v_actor,p_target_profile_id,case when p_active then 'employee_reactivated' else 'employee_deactivated' end,trim(p_reason));
end;
$$;
