-- Controlled enrollment security boundary.
-- Revoke direct client access to the legacy GPS attendance RPC, while keeping
-- the guarded enrollment wrapper available for users without an approved device.
-- The wrapper permits only no-device/first-pending users and blocks ACTIVE,
-- REJECTED, and REVOKED device states.
revoke execute on function public.record_attendance(
  public.attendance_action,
  double precision,
  double precision,
  double precision,
  timestamptz
) from public, anon, authenticated, service_role;

grant execute on function public.record_attendance_enrollment(
  public.attendance_action,
  double precision,
  double precision,
  double precision,
  timestamptz
) to authenticated;
