-- Permit audited removal of an account only after the API confirms there is no attendance or leave history.
-- Preserve the audit and invitation rows, but detach their optional reference to the deleted Auth/profile UUID.
alter table public.employee_admin_audit
  alter column actor_profile_id drop not null;
alter table public.employee_admin_audit
  drop constraint if exists employee_admin_audit_actor_profile_id_fkey;
alter table public.employee_admin_audit
  add constraint employee_admin_audit_actor_profile_id_fkey
  foreign key (actor_profile_id) references public.profiles(id) on delete set null;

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

-- Preserve the UUIDs in the immutable audit payload before optional profile references are nulled.
create or replace function public.preserve_deleted_employee_admin_audit_identity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.employee_admin_audit
  set event_data = event_data
    || case when actor_profile_id = old.id then jsonb_build_object('deleted_actor_profile_id', old.id) else '{}'::jsonb end
    || case when target_profile_id = old.id then jsonb_build_object('deleted_target_profile_id', old.id) else '{}'::jsonb end
  where actor_profile_id = old.id or target_profile_id = old.id;
  return old;
end;
$$;

drop trigger if exists preserve_deleted_employee_admin_audit_identity on public.profiles;
create trigger preserve_deleted_employee_admin_audit_identity
before delete on public.profiles
for each row execute function public.preserve_deleted_employee_admin_audit_identity();
