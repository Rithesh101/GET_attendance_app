alter function public.admin_approve_leave_override(uuid,date,date,text,text) owner to attendance_admin_api_owner;
alter function public.admin_revoke_leave_override(uuid,text) owner to attendance_admin_api_owner;
revoke all on function public.admin_approve_leave_override(uuid,date,date,text,text) from public,anon,service_role;
revoke all on function public.admin_revoke_leave_override(uuid,text) from public,anon,service_role;
grant execute on function public.admin_approve_leave_override(uuid,date,date,text,text) to authenticated;
grant execute on function public.admin_revoke_leave_override(uuid,text) to authenticated;
