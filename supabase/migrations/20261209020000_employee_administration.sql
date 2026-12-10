-- Server-managed invitation ledger and append-only administrator audit.
create table public.employee_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null check (length(trim(full_name)) between 1 and 120),
  department text not null default '' check (length(department) <= 120),
  auth_user_id uuid unique references auth.users(id) on delete restrict,
  invitation_status text not null default 'inviting'
    check (invitation_status in ('inviting','pending','accepted','expired','failed')),
  invited_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  last_sent_at timestamptz,
  expires_at timestamptz,
  accepted_at timestamptz,
  unique (email)
);
create index employee_invitations_status_created_idx
  on public.employee_invitations(invitation_status, created_at desc);

create table public.employee_admin_audit (
  audit_id uuid primary key default gen_random_uuid(),
  actor_profile_id uuid not null references public.profiles(id) on delete restrict,
  target_profile_id uuid references public.profiles(id) on delete restrict,
  invitation_id uuid references public.employee_invitations(id) on delete restrict,
  event_type text not null check (length(event_type) between 1 and 80),
  reason text,
  event_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index employee_admin_audit_target_created_idx
  on public.employee_admin_audit(target_profile_id, created_at desc);
alter table public.employee_invitations enable row level security;
alter table public.employee_admin_audit enable row level security;
revoke all on public.employee_invitations, public.employee_admin_audit from public, anon, authenticated;
grant select, insert, update on public.employee_invitations to service_role;
grant select, insert on public.employee_admin_audit to service_role;

create function public.reject_employee_admin_audit_mutation()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin raise exception 'Employee administration audit is append-only' using errcode='55000'; end;
$$;
revoke all on function public.reject_employee_admin_audit_mutation() from public, anon, authenticated, service_role;
create trigger employee_admin_audit_append_only
before update or delete on public.employee_admin_audit
for each row execute function public.reject_employee_admin_audit_mutation();

create function public.admin_change_employee_role(
  p_target_profile_id uuid,
  p_new_role public.app_role,
  p_reason text,
  p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer
set search_path=pg_catalog,public,reporting_private,device_private,auth as $$
declare
  v_actor uuid := auth.uid();
  v_old_role public.app_role;
  v_active boolean;
  v_admin_count integer;
  v_designated uuid;
  v_replacement_role public.app_role;
  v_replacement_active boolean;
begin
  if v_actor is null or public.current_app_role() <> 'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  if p_target_profile_id is null or p_target_profile_id = v_actor
     or p_new_role is null or nullif(trim(p_reason),'') is null or length(trim(p_reason)) > 500 then
    raise exception 'A different target, valid role, and reason are required' using errcode='22023';
  end if;
  select role,is_active into v_old_role,v_active from public.profiles
    where id=p_target_profile_id for update;
  if not found or v_active is distinct from true then raise exception 'Target must be an active employee account'; end if;
  if v_old_role=p_new_role then raise exception 'The target already has that role'; end if;

  if p_new_role='employee' then
    if v_old_role <> 'admin' then raise exception 'Only an administrator can be demoted'; end if;
    select count(*) into v_admin_count from public.profiles where role='admin' and is_active;
    if v_admin_count <= 1 then raise exception 'The last active administrator cannot be demoted'; end if;
    select profile_id into v_designated from reporting_private.designated_admin_config where singleton=true for update;
    if v_designated=p_target_profile_id then
      if p_replacement_admin_id is null or p_replacement_admin_id=p_target_profile_id then
        raise exception 'Choose a replacement designated administrator before demotion';
      end if;
      select role,is_active into v_replacement_role,v_replacement_active from public.profiles
        where id=p_replacement_admin_id for update;
      if not found or v_replacement_active is distinct from true then raise exception 'Replacement must be active'; end if;
      if v_replacement_role='employee' then
        update public.profiles set role='admin' where id=p_replacement_admin_id;
        insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
          values(v_actor,p_replacement_admin_id,'role_promoted_for_designated_admin_replacement',trim(p_reason));
      end if;
      if v_replacement_role not in ('employee','admin') then raise exception 'Invalid replacement role'; end if;
      perform public.change_designated_admin(p_replacement_admin_id,trim(p_reason));
    elsif p_replacement_admin_id is not null then
      raise exception 'A replacement is only valid when replacing the designated administrator';
    end if;
  elsif p_new_role='admin' then
    if v_old_role <> 'employee' or p_replacement_admin_id is not null then
      raise exception 'Only an active employee can be promoted';
    end if;
  else
    raise exception 'Unsupported application role';
  end if;

  update public.profiles set role=p_new_role where id=p_target_profile_id;
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason,event_data)
    values(v_actor,p_target_profile_id,case when p_new_role='admin' then 'role_promoted' else 'role_demoted' end,
      trim(p_reason),jsonb_build_object('old_role',v_old_role,'new_role',p_new_role));
end;
$$;
revoke all on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) from public,anon;
grant execute on function public.admin_change_employee_role(uuid,public.app_role,text,uuid) to authenticated;

create function public.admin_set_employee_active(
  p_target_profile_id uuid,
  p_active boolean,
  p_reason text,
  p_replacement_admin_id uuid default null
)
returns void language plpgsql security definer
set search_path=pg_catalog,public,reporting_private,device_private,auth as $$
declare
  v_actor uuid := auth.uid();
  v_role public.app_role;
  v_active boolean;
  v_admin_count integer;
  v_designated uuid;
  v_replacement_role public.app_role;
  v_replacement_active boolean;
begin
  if v_actor is null or public.current_app_role() <> 'admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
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
      if p_replacement_admin_id is null or p_replacement_admin_id in (p_target_profile_id,v_actor) then
        raise exception 'Choose a different replacement designated administrator';
      end if;
      select role,is_active into v_replacement_role,v_replacement_active from public.profiles where id=p_replacement_admin_id for update;
      if not found or v_replacement_active is distinct from true then raise exception 'Replacement must be active'; end if;
      if v_replacement_role='employee' then
        update public.profiles set role='admin' where id=p_replacement_admin_id;
        insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
          values(v_actor,p_replacement_admin_id,'role_promoted_for_designated_admin_replacement',trim(p_reason));
      end if;
      perform public.change_designated_admin(p_replacement_admin_id,trim(p_reason));
    elsif p_replacement_admin_id is not null then
      raise exception 'Replacement is only valid for a designated administrator';
    end if;
  elsif p_replacement_admin_id is not null then
    raise exception 'Replacement is only valid when deactivating the designated administrator';
  end if;

  update public.profiles set is_active=p_active where id=p_target_profile_id;
  if not p_active then
    with revoked as (
      update device_private.employee_devices
         set status='REVOKED',revoked_at=clock_timestamp(),revoked_by=v_actor,
             revocation_reason=left(trim(p_reason),500),updated_at=clock_timestamp()
       where employee_id=p_target_profile_id and status='ACTIVE'
       returning employee_id,id
    )
    insert into device_private.security_audit(employee_id,device_id,actor_id,event_type,detail)
      select employee_id,id,v_actor,'employee_deactivated','Administrator deactivated account and revoked device: '||left(trim(p_reason),300) from revoked;
  end if;
  insert into public.employee_admin_audit(actor_profile_id,target_profile_id,event_type,reason)
    values(v_actor,p_target_profile_id,case when p_active then 'employee_reactivated' else 'employee_deactivated' end,trim(p_reason));
end;
$$;
revoke all on function public.admin_set_employee_active(uuid,boolean,text,uuid) from public,anon;
grant execute on function public.admin_set_employee_active(uuid,boolean,text,uuid) to authenticated;
