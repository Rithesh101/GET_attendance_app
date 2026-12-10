-- Tighten the table ACL as well as RLS. Attendance writes must enter through
-- the device-verified server flow; clients retain the existing read/report path.
revoke insert, update, delete on public.attendance_sessions from public, anon, authenticated;
grant select on public.attendance_sessions to authenticated;
