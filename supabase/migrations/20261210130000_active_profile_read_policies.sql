-- Inactive Auth sessions must not retain PostgREST access to profile or attendance rows.
-- Admin access still depends on current_app_role(), which only resolves active admins.
drop policy if exists "employees read own profile; admin reads all" on public.profiles;
create policy "active employees read own profile; admin reads all"
on public.profiles for select to authenticated
using ((id = auth.uid() and is_active = true) or public.current_app_role() = 'admin');

drop policy if exists "employees read own sessions; admin reads all" on public.attendance_sessions;
create policy "active employees read own sessions; admin reads all"
on public.attendance_sessions for select to authenticated
using ((employee_id = auth.uid() and public.current_app_role() = 'employee') or public.current_app_role() = 'admin');
