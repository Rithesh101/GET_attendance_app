-- Supports complete date-range reporting ordered by punch-in time and ID.
-- Existing RLS policies remain responsible for employee/admin row access.
create index if not exists attendance_reporting_range_idx
  on public.attendance_sessions (punch_in_at desc, id desc);
