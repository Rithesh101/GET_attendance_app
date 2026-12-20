-- Audited one-time bootstrap for installations with multiple existing admins.
-- This does not choose an administrator. A database operator must supply the
-- selected active admin UUID and a documented reason during controlled rollout.
create or replace function public.bootstrap_designated_admin(
  p_profile_id uuid,
  p_reason text
)
returns bigint
language plpgsql
security definer
set search_path=pg_catalog,public,reporting_private
as $$
declare
  v_role public.app_role;
  v_active boolean;
  v_old_profile_id uuid;
  v_version bigint;
begin
  if session_user <> 'postgres' then
    raise exception 'Database operator identity required' using errcode='42501';
  end if;
  if p_profile_id is null or nullif(trim(p_reason),'') is null or length(trim(p_reason)) > 500 then
    raise exception 'A valid active admin and audit reason are required' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(772001,1);
  select role,is_active into v_role,v_active from public.profiles where id=p_profile_id for update;
  if not found or v_role <> 'admin' or v_active is distinct from true then
    raise exception 'Designated recipient must be an active administrator' using errcode='22023';
  end if;
  select profile_id,version into v_old_profile_id,v_version
    from reporting_private.designated_admin_config where singleton=true for update;
  if found then
    raise exception 'Designated administrator is already initialized' using errcode='23505';
  end if;
  insert into reporting_private.designated_admin_config(singleton,profile_id,changed_by,changed_at,version)
    values(true,p_profile_id,null,clock_timestamp(),1);
  insert into reporting_private.designated_admin_audit(
    old_profile_id,new_profile_id,actor_profile_id,actor_db_role,reason
  ) values(null,p_profile_id,null,session_user,trim(p_reason));
  return 1;
end;
$$;
alter function public.bootstrap_designated_admin(uuid,text) owner to postgres;
revoke all on function public.bootstrap_designated_admin(uuid,text)
  from public,anon,authenticated,service_role,report_worker;
