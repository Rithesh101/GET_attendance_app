-- Forward-only guard for the controlled enrollment window.
-- The original record_attendance RPC remains unavailable to authenticated callers
-- on environments where device-security migrations have already been applied.
create or replace function public.record_attendance_enrollment(
  p_action public.attendance_action,
  p_lat double precision,
  p_lng double precision,
  p_accuracy_m double precision,
  p_captured_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, device_private, pg_temp
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Please sign in first' using errcode = '28000';
  end if;

  if not exists (
    select 1 from public.profiles
    where id = v_user and is_active = true
  ) then
    raise exception 'Your employee account is inactive or not configured';
  end if;

  -- An approved device always requires WebAuthn. A rejected or revoked
  -- registration must never silently fall back to GPS-only attendance.
  if exists (
    select 1 from device_private.employee_devices
    where employee_id = v_user and status in ('ACTIVE', 'REJECTED', 'REVOKED')
  ) then
    raise exception 'Device verification is required or device access is blocked. Use your approved device or contact the administrator.';
  end if;

  -- No device, or only a first PENDING_APPROVAL enrollment, may use the
  -- existing strict GPS/geofence validation during the enrollment window.
  return public.record_attendance(
    p_action, p_lat, p_lng, p_accuracy_m, p_captured_at
  );
end;
$$;

revoke all on function public.record_attendance_enrollment(
  public.attendance_action, double precision, double precision, double precision, timestamptz
) from public, anon, service_role;
grant execute on function public.record_attendance_enrollment(
  public.attendance_action, double precision, double precision, double precision, timestamptz
) to authenticated;
