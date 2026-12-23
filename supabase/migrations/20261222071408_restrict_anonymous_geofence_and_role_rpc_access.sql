-- Restrict authenticated application entry points from anonymous callers.
-- Each function retains its existing in-function authorization checks.
revoke execute on function public.current_app_role() from public, anon;
grant execute on function public.current_app_role() to authenticated;
revoke execute on function public.get_active_office_geofence() from public, anon;
grant execute on function public.get_active_office_geofence() to authenticated;
revoke execute on function public.save_office_geofence(text,jsonb,integer) from public, anon;
grant execute on function public.save_office_geofence(text,jsonb,integer) to authenticated;
