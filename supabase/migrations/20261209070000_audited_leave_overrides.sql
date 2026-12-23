-- Admin-only leave overrides. This deliberately does not modify attendance_sessions.
-- Applying this migration requires an approved local migration plan and backup.
do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname='attendance_admin_api_owner') then
    create role attendance_admin_api_owner nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end
$roles$;
grant attendance_admin_api_owner to postgres;
grant usage,create on schema public to attendance_admin_api_owner;
grant usage on schema auth to attendance_admin_api_owner;
grant execute on function auth.uid() to attendance_admin_api_owner;

create table public.attendance_leave_overrides (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles(id),
  start_date date not null,
  end_date date not null,
  leave_type text not null check (length(trim(leave_type)) between 1 and 80),
  reason text not null check (length(trim(reason)) between 1 and 1000),
  previous_status text not null default 'Absent' check (previous_status='Absent'),
  new_status text not null default 'Approved leave' check (new_status='Approved leave'),
  status text not null default 'approved' check (status in ('approved','revoked')),
  actor_id uuid not null references public.profiles(id),
  approved_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id),
  revoke_reason text,
  constraint leave_override_valid_range check (end_date >= start_date and end_date <= start_date + 90),
  constraint leave_override_revoke_fields check ((status='approved' and revoked_at is null and revoked_by is null) or (status='revoked' and revoked_at is not null and revoked_by is not null))
);
create index attendance_leave_overrides_employee_dates_idx on public.attendance_leave_overrides(employee_id,start_date,end_date);
alter table public.attendance_leave_overrides enable row level security;
revoke all on public.attendance_leave_overrides from public,anon,authenticated;

create table public.attendance_leave_override_audit (
  id bigint generated always as identity primary key,
  override_id uuid not null references public.attendance_leave_overrides(id),
  employee_id uuid not null references public.profiles(id),
  actor_id uuid not null references public.profiles(id),
  event_type text not null check (event_type in ('approved','revoked')),
  previous_status text not null,
  new_status text not null,
  reason text not null,
  occurred_at timestamptz not null default now()
);
alter table public.attendance_leave_override_audit enable row level security;
revoke all on public.attendance_leave_override_audit from public,anon,authenticated,service_role;
revoke all on public.attendance_leave_overrides from service_role;
grant select (id,role,is_active) on public.profiles to attendance_admin_api_owner;
create policy attendance_admin_api_profile_lookup
  on public.profiles for select to attendance_admin_api_owner using (true);
alter table public.attendance_leave_overrides owner to attendance_admin_api_owner;
alter table public.attendance_leave_override_audit owner to attendance_admin_api_owner;
revoke all on sequence public.attendance_leave_override_audit_id_seq from public,anon,authenticated,service_role;

create function public.admin_approve_leave_override(p_employee_id uuid,p_start_date date,p_end_date date,p_leave_type text,p_reason text)
returns uuid language plpgsql security definer set search_path=pg_catalog,auth,public,pg_temp as $$
declare actor uuid:=auth.uid(); result_id uuid;
begin
 if actor is null or not exists(select 1 from public.profiles where id=actor and is_active and role='admin') then raise exception 'Administrator access required' using errcode='42501'; end if;
 if actor=p_employee_id then raise exception 'Administrators cannot approve their own leave' using errcode='42501'; end if;
 if p_start_date is null or p_end_date is null or p_end_date<p_start_date or p_end_date>p_start_date+90 then raise exception 'Leave date range must be valid and no longer than 91 days'; end if;
 if length(trim(coalesce(p_leave_type,''))) not between 1 and 80 or length(trim(coalesce(p_reason,''))) not between 1 and 1000 then raise exception 'Leave type and reason are required'; end if;
 if not exists(select 1 from public.profiles where id=p_employee_id and is_active and role='employee') then raise exception 'Active employee account required'; end if;
 perform pg_catalog.pg_advisory_xact_lock(771009,pg_catalog.hashtext(p_employee_id::text));
 if exists(select 1 from public.attendance_leave_overrides where employee_id=p_employee_id and status='approved' and daterange(start_date,end_date,'[]') && daterange(p_start_date,p_end_date,'[]')) then raise exception 'An active leave approval already covers part of this range'; end if;
 insert into public.attendance_leave_overrides(employee_id,start_date,end_date,leave_type,reason,actor_id)
 values(p_employee_id,p_start_date,p_end_date,trim(p_leave_type),trim(p_reason),actor) returning id into result_id;
 insert into public.attendance_leave_override_audit(override_id,employee_id,actor_id,event_type,previous_status,new_status,reason)
 values(result_id,p_employee_id,actor,'approved','Absent','Approved leave',trim(p_reason));
 return result_id;
end $$;
alter function public.admin_approve_leave_override(uuid,date,date,text,text) owner to attendance_admin_api_owner;

create function public.admin_revoke_leave_override(p_override_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=pg_catalog,auth,public,pg_temp as $$
declare actor uuid:=auth.uid(); item public.attendance_leave_overrides%rowtype;
begin
 if actor is null or not exists(select 1 from public.profiles where id=actor and is_active and role='admin') then raise exception 'Administrator access required' using errcode='42501'; end if;
 if length(trim(coalesce(p_reason,''))) not between 1 and 1000 then raise exception 'A revocation reason is required'; end if;
 select * into item from public.attendance_leave_overrides where id=p_override_id for update;
 if not found then raise exception 'Leave approval not found'; end if;
 if item.status<>'approved' then raise exception 'Leave approval is already revoked'; end if;
 update public.attendance_leave_overrides set status='revoked',revoked_at=now(),revoked_by=actor,revoke_reason=trim(p_reason) where id=item.id;
 insert into public.attendance_leave_override_audit(override_id,employee_id,actor_id,event_type,previous_status,new_status,reason)
 values(item.id,item.employee_id,actor,'revoked','Approved leave','Absent',trim(p_reason));
end $$;
alter function public.admin_revoke_leave_override(uuid,text) owner to attendance_admin_api_owner;
revoke all on function public.admin_approve_leave_override(uuid,date,date,text,text) from public,anon,service_role;
revoke all on function public.admin_revoke_leave_override(uuid,text) from public,anon,service_role;
grant execute on function public.admin_approve_leave_override(uuid,date,date,text,text) to authenticated;
grant execute on function public.admin_revoke_leave_override(uuid,text) to authenticated;
