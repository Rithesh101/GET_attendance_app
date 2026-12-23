-- Employees may update only their own non-identity profile fields.
-- Role and active-state writes are removed from browser sessions until they
-- can be performed through audited, authorization-checked administration RPCs.
drop policy if exists "employee edits own profile" on public.profiles;
create policy "employee edits own profile"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

revoke update (role, is_active) on public.profiles from authenticated;
grant update (full_name, department) on public.profiles to authenticated;
