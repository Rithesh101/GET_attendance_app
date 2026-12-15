-- Resolve the leave RPC actor from the PostgREST JWT subject.
-- The SECURITY DEFINER owner intentionally has no USAGE on the auth schema,
-- so auth.uid() cannot be called from these functions.
create or replace function public.admin_approve_leave_override(
  p_employee_id uuid, p_start_date date, p_end_date date, p_leave_type text, p_reason text
)
returns uuid language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  actor uuid := coalesce(
    nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
    nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
  result_id uuid;
begin
  if actor is null or not exists (
    select 1 from public.profiles where id=actor and is_active=true and role='admin'
  ) then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  if actor=p_employee_id then
    raise exception 'Administrators cannot approve their own leave' using errcode='42501';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date<p_start_date or p_end_date>p_start_date+90 then
    raise exception 'Leave date range must be valid and no longer than 91 days';
  end if;
  if length(trim(coalesce(p_leave_type,''))) not between 1 and 80
     or length(trim(coalesce(p_reason,''))) not between 1 and 1000 then
    raise exception 'Leave type and reason are required';
  end if;
  if not exists (
    select 1 from public.profiles where id=p_employee_id and is_active=true and role='employee'
  ) then
    raise exception 'Active employee account required';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(771009,pg_catalog.hashtext(p_employee_id::text));
  if exists (
    select 1 from public.attendance_leave_overrides
    where employee_id=p_employee_id and status='approved'
      and daterange(start_date,end_date,'[]') && daterange(p_start_date,p_end_date,'[]')
  ) then
    raise exception 'An active leave approval already covers part of this range';
  end if;
  insert into public.attendance_leave_overrides(employee_id,start_date,end_date,leave_type,reason,actor_id)
  values(p_employee_id,p_start_date,p_end_date,trim(p_leave_type),trim(p_reason),actor)
  returning id into result_id;
  insert into public.attendance_leave_override_audit(
    override_id,employee_id,actor_id,event_type,previous_status,new_status,reason
  ) values(result_id,p_employee_id,actor,'approved','Absent','Approved leave',trim(p_reason));
  return result_id;
end;
$$;

create or replace function public.admin_revoke_leave_override(p_override_id uuid,p_reason text)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  actor uuid := coalesce(
    nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
    nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
  item public.attendance_leave_overrides%rowtype;
begin
  if actor is null or not exists (
    select 1 from public.profiles where id=actor and is_active=true and role='admin'
  ) then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  if length(trim(coalesce(p_reason,''))) not between 1 and 1000 then
    raise exception 'A revocation reason is required';
  end if;
  select * into item from public.attendance_leave_overrides where id=p_override_id for update;
  if not found then raise exception 'Leave approval not found'; end if;
  if item.status<>'approved' then raise exception 'Leave approval is already revoked'; end if;
  update public.attendance_leave_overrides
  set status='revoked',revoked_at=now(),revoked_by=actor,revoke_reason=trim(p_reason)
  where id=item.id;
  insert into public.attendance_leave_override_audit(
    override_id,employee_id,actor_id,event_type,previous_status,new_status,reason
  ) values(item.id,item.employee_id,actor,'revoked','Approved leave','Absent',trim(p_reason));
end;
$$;

alter function public.admin_approve_leave_override(uuid,date,date,text,text) owner to attendance_admin_api_owner;
alter function public.admin_revoke_leave_override(uuid,text) owner to attendance_admin_api_owner;
revoke all on function public.admin_approve_leave_override(uuid,date,date,text,text) from public,anon,service_role;
revoke all on function public.admin_revoke_leave_override(uuid,text) from public,anon,service_role;
grant execute on function public.admin_approve_leave_override(uuid,date,date,text,text) to authenticated;
grant execute on function public.admin_revoke_leave_override(uuid,text) to authenticated;
