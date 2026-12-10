create table reporting_private.designated_admin_config (
  singleton boolean primary key default true check (singleton),
  profile_id uuid not null references public.profiles(id) on delete restrict,
  changed_by uuid references public.profiles(id) on delete restrict,
  changed_at timestamptz not null default clock_timestamp(),
  version bigint not null default 1 check (version > 0)
);

create table reporting_private.designated_admin_audit (
  audit_id uuid primary key default gen_random_uuid(),
  old_profile_id uuid references public.profiles(id) on delete restrict,
  new_profile_id uuid not null references public.profiles(id) on delete restrict,
  actor_profile_id uuid references public.profiles(id) on delete restrict,
  actor_db_role text not null,
  changed_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(trim(reason)) > 0)
);

-- Needed only while assigning ownership of the public RPC wrapper below.
grant create on schema public to report_api_owner;

alter table reporting_private.designated_admin_config enable row level security;
alter table reporting_private.designated_admin_audit enable row level security;
create policy report_api_admin_config_all
  on reporting_private.designated_admin_config to report_api_owner
  using (true) with check (true);
create policy report_api_admin_audit_all
  on reporting_private.designated_admin_audit to report_api_owner
  using (true) with check (true);
grant select, insert, update, delete on reporting_private.designated_admin_config to report_api_owner;
grant select, insert on reporting_private.designated_admin_audit to report_api_owner;

create function reporting_private.set_report_context(p_profile_id uuid, p_team_mode boolean default false)
returns void
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  perform pg_catalog.set_config('reporting_private.profile_id', coalesce(p_profile_id::text, ''), true);
  perform pg_catalog.set_config('reporting_private.team_mode', case when p_team_mode then 'on' else 'off' end, true);
end;
$$;
alter function reporting_private.set_report_context(uuid, boolean) owner to report_api_owner;
revoke all on function reporting_private.set_report_context(uuid, boolean) from public, anon, authenticated, report_worker;
grant execute on function reporting_private.set_report_context(uuid, boolean) to report_api_owner;

create function reporting_private.is_designated_admin(p_profile_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public
as $$
declare
  v_config_id uuid;
  v_role public.app_role;
  v_active boolean;
begin
  if p_profile_id is null then return false; end if;
  perform reporting_private.set_report_context(p_profile_id, false);
  select p.role, p.is_active into v_role, v_active
    from public.profiles p where p.id = p_profile_id;
  select c.profile_id into v_config_id
    from reporting_private.designated_admin_config c where c.singleton = true;
  return found and v_config_id = p_profile_id and v_active is true and v_role = 'admin';
end;
$$;
alter function reporting_private.is_designated_admin(uuid) owner to report_api_owner;
revoke all on function reporting_private.is_designated_admin(uuid) from public, anon, authenticated, report_worker;
grant execute on function reporting_private.is_designated_admin(uuid) to report_api_owner;

create function reporting_private.change_designated_admin(p_new_profile_id uuid, p_reason text)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, reporting_private, public, auth
as $$
declare
  v_actor uuid := reporting_private.current_actor_id();
  v_old_profile_id uuid;
  v_role public.app_role;
  v_active boolean;
  v_admin_count integer;
  v_version bigint;
begin
  if v_actor is null or p_new_profile_id is null or nullif(trim(p_reason), '') is null then
    raise exception 'Authorized actor, target profile, and reason are required' using errcode = '22023';
  end if;
  if not reporting_private.is_designated_admin(v_actor) then
    perform reporting_private.set_report_context(v_actor, true);
    select p.role, p.is_active into v_role, v_active from public.profiles p where p.id = v_actor;
    select count(*) into v_admin_count from public.profiles p where p.role = 'admin' and p.is_active;
    if v_admin_count <> 1 or v_role <> 'admin' or v_active is distinct from true then
      raise exception 'Only the sole active admin may bootstrap the designation' using errcode = '42501';
    end if;
  end if;
  perform reporting_private.set_report_context(p_new_profile_id, false);
  select p.role, p.is_active into v_role, v_active from public.profiles p where p.id = p_new_profile_id;
  if v_role is distinct from 'admin' or v_active is distinct from true then
    raise exception 'Designated recipient must be an active admin profile' using errcode = '22023';
  end if;
  select c.profile_id, c.version into v_old_profile_id, v_version
    from reporting_private.designated_admin_config c where c.singleton = true for update;
  v_version := coalesce(v_version, 0) + 1;
  insert into reporting_private.designated_admin_config(singleton, profile_id, changed_by, changed_at, version)
    values (true, p_new_profile_id, v_actor, clock_timestamp(), v_version)
  on conflict (singleton) do update set profile_id = excluded.profile_id,
    changed_by = excluded.changed_by, changed_at = excluded.changed_at, version = excluded.version;
  insert into reporting_private.designated_admin_audit(old_profile_id, new_profile_id, actor_profile_id, actor_db_role, reason)
    values (v_old_profile_id, p_new_profile_id, v_actor, session_user, p_reason);
  return v_version;
end;
$$;
alter function reporting_private.change_designated_admin(uuid, text) owner to report_api_owner;

create function public.change_designated_admin(p_new_profile_id uuid, p_reason text)
returns bigint
language sql
security definer
set search_path = pg_catalog, reporting_private
as $$ select reporting_private.change_designated_admin(p_new_profile_id, p_reason) $$;
alter function public.change_designated_admin(uuid, text) owner to report_api_owner;
revoke create on schema public from report_api_owner;

