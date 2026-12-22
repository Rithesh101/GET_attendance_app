-- Scheduled cutover only: apply after the controlled enrollment exit criteria are met.
-- This is the server-side enforcement boundary; frontend mode is not a security control.
revoke execute on function public.record_attendance(
  public.attendance_action,
  double precision,
  double precision,
  double precision,
  timestamptz
) from public, anon, authenticated, service_role;

-- The trusted attendance_executor remains the only caller of the device-bound
-- SECURITY DEFINER attendance commit RPC (granted in 20261208011500).
revoke execute on function public.device_server_commit_attendance(
  uuid, uuid, public.attendance_action, double precision, double precision,
  double precision, timestamptz, bigint
) from public, anon, authenticated, service_role;
grant execute on function public.device_server_commit_attendance(
  uuid, uuid, public.attendance_action, double precision, double precision,
  double precision, timestamptz, bigint
) to attendance_executor;
