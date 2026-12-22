create or replace function public.device_security_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, device_private, pg_temp
as $function$
declare
  u uuid := auth.uid();
  r jsonb;
begin
  if u is null then
    raise exception 'Sign in required' using errcode='28000';
  end if;
  if public.current_app_role()='admin' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',d.id,'employee_id',d.employee_id,'employee_name',p.full_name,
      'device_label',d.device_label,'status',d.status,'created_at',d.created_at,
      'approved_at',d.approved_at,'approved_by',d.approved_by,'approver_name',ap.full_name,
      'rejected_at',d.rejected_at,'rejected_by',d.rejected_by,'rejector_name',rp.full_name,
      'rejection_reason',d.rejection_reason,'revoked_at',d.revoked_at,'revoked_by',d.revoked_by,
      'revoker_name',vp.full_name,'revocation_reason',d.revocation_reason,
      'device_type',d.device_type,'backup_eligible',d.backup_eligible,'backed_up',d.backed_up
    ) order by d.created_at desc),'[]'::jsonb)
    into r from device_private.employee_devices d
    join public.profiles p on p.id=d.employee_id
    left join public.profiles ap on ap.id=d.approved_by
    left join public.profiles rp on rp.id=d.rejected_by
    left join public.profiles vp on vp.id=d.revoked_by;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',d.id,'device_label',d.device_label,'status',d.status,'created_at',d.created_at,
      'approved_at',d.approved_at,'rejection_reason',d.rejection_reason,'revoked_at',d.revoked_at,
      'revocation_reason',d.revocation_reason,'device_type',d.device_type,
      'backup_eligible',d.backup_eligible,'backed_up',d.backed_up
    ) order by d.created_at desc),'[]'::jsonb)
    into r from device_private.employee_devices d where d.employee_id=u;
  end if;
  return r;
end $function$;
