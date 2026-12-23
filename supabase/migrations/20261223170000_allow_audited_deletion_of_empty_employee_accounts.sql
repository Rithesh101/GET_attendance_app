-- Permit audited removal of an account only after the API confirms there is no attendance or leave history.
-- Preserve the audit and invitation rows, but detach their optional reference to the deleted Auth/profile UUID.
alter table public.employee_admin_audit
  drop constraint if exists employee_admin_audit_target_profile_id_fkey;
alter table public.employee_admin_audit
  add constraint employee_admin_audit_target_profile_id_fkey
  foreign key (target_profile_id) references public.profiles(id) on delete set null;

alter table public.employee_invitations
  drop constraint if exists employee_invitations_auth_user_id_fkey;
alter table public.employee_invitations
  add constraint employee_invitations_auth_user_id_fkey
  foreign key (auth_user_id) references auth.users(id) on delete set null;
