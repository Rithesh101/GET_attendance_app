-- Employee deletion eligibility must not depend on service_role table reads.
-- The employee-admin executor receives only this narrow, read-only decision.
create or replace function public.employee_admin_delete_eligibility(
  p_actor_id uuid,
  p_target_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=pg_catalog,public
as $$
declare
  v_actor_role public.app_role;
  v_actor_active boolean;
  v_target_exists boolean;
  v_session_count bigint;
  v_leave_count bigint;
begin
  if session_user <> 'employee_admin_executor' then
    raise exception 'Employee administration executor identity required' using errcode='42501';
  end if;
  if p_actor_id is null or p_target_id is null or p_actor_id = p_target_id then
    raise exception 'A different actor and target are required' using errcode='22023';
  end if;

  select role,is_active into v_actor_role,v_actor_active
    from public.profiles where id=p_actor_id;
  if not found or v_actor_role <> 'admin' or v_actor_active is distinct from true then
    raise exception 'Active administrator access required' using errcode='42501';
  end if;

  select exists(select 1 from public.profiles where id=p_target_id)
    into v_target_exists;
  if not v_target_exists then
    raise exception 'Employee profile not found' using errcode='P0002';
  end if;

  select count(*) into v_session_count
    from public.attendance_sessions where employee_id=p_target_id;
  select count(*) into v_leave_count
    from public.attendance_leave_overrides where employee_id=p_target_id;

  return jsonb_build_object(
    'profile_exists',true,
    'has_attendance_history',v_session_count > 0,
    'has_leave_history',v_leave_count > 0,
    'can_delete_without_history',v_session_count = 0 and v_leave_count = 0
  );
end;
$$;

alter function public.employee_admin_delete_eligibility(uuid,uuid) owner to postgres;
revoke all on function public.employee_admin_delete_eligibility(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.employee_admin_delete_eligibility(uuid,uuid)
  to employee_admin_executor;
