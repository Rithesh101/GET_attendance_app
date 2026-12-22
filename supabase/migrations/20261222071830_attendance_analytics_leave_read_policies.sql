create policy "active employees read own leave; admin reads all"
on public.attendance_leave_overrides
for select
to authenticated
using (
  (employee_id = auth.uid() and public.current_app_role() = 'employee'::public.app_role)
  or public.current_app_role() = 'admin'::public.app_role
);

create policy "employees read own leave audit; admin reads all"
on public.attendance_leave_override_audit
for select
to authenticated
using (
  (employee_id = auth.uid() and public.current_app_role() = 'employee'::public.app_role)
  or public.current_app_role() = 'admin'::public.app_role
);

grant select on table public.attendance_leave_overrides to authenticated;
grant select on table public.attendance_leave_override_audit to authenticated;
