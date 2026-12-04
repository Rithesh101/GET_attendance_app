-- Apply this migration to an existing Office Attendance database.
-- It adds a safe RPC that returns the saved PostGIS polygon as GeoJSON so the
-- browser can reload and display the exact boundary without serializing the
-- raw PostGIS geometry column through PostgREST.

create or replace function public.get_active_office_geofence()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'Please sign in first' using errcode = '28000';
  end if;

  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and is_active = true
  ) then
    raise exception 'Your employee account is inactive or not configured';
  end if;

  select jsonb_build_object(
    'id', id,
    'office_name', office_name,
    'boundary_geojson', extensions.ST_AsGeoJSON(boundary, 9)::jsonb,
    'max_accuracy_m', max_accuracy_m,
    'is_active', is_active,
    'updated_at', updated_at
  )
  into v_result
  from public.office_geofences
  where is_active = true
  order by updated_at desc
  limit 1;

  return v_result;
end;
$$;

revoke all on function public.get_active_office_geofence() from public;
grant execute on function public.get_active_office_geofence() to authenticated;

-- Keep the save RPC executable only by authenticated users. The function
-- itself checks that the caller's profile role is admin.
revoke all on function public.save_office_geofence(text, jsonb, integer) from public;
grant execute on function public.save_office_geofence(text, jsonb, integer) to authenticated;
