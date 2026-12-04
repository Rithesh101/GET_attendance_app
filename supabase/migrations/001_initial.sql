-- Run in the Supabase SQL Editor. Enable PostGIS in the Extensions panel first,
-- preferably in the `extensions` schema. This migration assumes that setup.
create extension if not exists pgcrypto with schema extensions;
create extension if not exists postgis with schema extensions;

create type public.app_role as enum ('admin', 'employee');
create type public.attendance_action as enum ('punch_in', 'punch_out');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  department text,
  role public.app_role not null default 'employee',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.office_geofences (
  id uuid primary key default gen_random_uuid(),
  office_name text not null default 'Main Office',
  boundary extensions.geometry(Polygon, 4326) not null,
  max_accuracy_m integer not null default 15 check (max_accuracy_m between 5 and 100),
  is_active boolean not null default true,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  constraint boundary_valid check (extensions.ST_IsValid(boundary) and not extensions.ST_IsEmpty(boundary))
);

create table public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles(id),
  punch_in_at timestamptz not null,
  punch_in_lat double precision not null,
  punch_in_lng double precision not null,
  punch_in_accuracy_m double precision not null,
  punch_out_at timestamptz,
  punch_out_lat double precision,
  punch_out_lng double precision,
  punch_out_accuracy_m double precision,
  created_at timestamptz not null default now(),
  constraint valid_punch_in_lat check (punch_in_lat between -90 and 90),
  constraint valid_punch_in_lng check (punch_in_lng between -180 and 180),
  constraint valid_punch_out_lat check (punch_out_lat is null or punch_out_lat between -90 and 90),
  constraint valid_punch_out_lng check (punch_out_lng is null or punch_out_lng between -180 and 180),
  constraint punch_out_fields_together check ((punch_out_at is null and punch_out_lat is null and punch_out_lng is null and punch_out_accuracy_m is null) or (punch_out_at is not null and punch_out_lat is not null and punch_out_lng is not null and punch_out_accuracy_m is not null)),
  constraint punch_out_after_in check (punch_out_at is null or punch_out_at >= punch_in_at)
);

create unique index one_open_session_per_employee
  on public.attendance_sessions(employee_id) where punch_out_at is null;
create index attendance_employee_date_idx on public.attendance_sessions(employee_id, punch_in_at desc);

create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer
set search_path = public
as $$ select role from public.profiles where id = auth.uid() and is_active = true $$;

alter table public.profiles enable row level security;
alter table public.office_geofences enable row level security;
alter table public.attendance_sessions enable row level security;

create policy "employees read own profile; admin reads all"
on public.profiles for select to authenticated
using (id = auth.uid() or public.current_app_role() = 'admin');
create policy "admin manages profiles"
on public.profiles for all to authenticated
using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');

create policy "authenticated users read active office boundary"
on public.office_geofences for select to authenticated
using (is_active = true or public.current_app_role() = 'admin');
create policy "admin manages office boundary"
on public.office_geofences for all to authenticated
using (public.current_app_role() = 'admin') with check (public.current_app_role() = 'admin');

create policy "employees read own sessions; admin reads all"
on public.attendance_sessions for select to authenticated
using (employee_id = auth.uid() or public.current_app_role() = 'admin');
-- No client INSERT/UPDATE/DELETE policies: attendance writes go through the
-- SECURITY DEFINER database function below, which validates the geofence.

create or replace function public.save_office_geofence(
  p_office_name text,
  p_geojson jsonb,
  p_max_accuracy_m integer default 15
) returns uuid
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
  v_geom extensions.geometry;
begin
  if auth.uid() is null or public.current_app_role() <> 'admin' then
    raise exception 'Only the administrator can configure the office boundary' using errcode = '42501';
  end if;
  if p_max_accuracy_m < 5 or p_max_accuracy_m > 100 then
    raise exception 'Accuracy threshold must be between 5 and 100 metres';
  end if;
  v_geom := extensions.ST_SetSRID(extensions.ST_GeomFromGeoJSON(p_geojson::text), 4326);
  if extensions.ST_GeometryType(v_geom) <> 'ST_Polygon' or not extensions.ST_IsValid(v_geom) or extensions.ST_IsEmpty(v_geom) then
    raise exception 'Draw a valid, closed polygon for the office boundary';
  end if;
  select id into v_id from public.office_geofences order by updated_at desc limit 1;
  if v_id is null then
    insert into public.office_geofences(office_name, boundary, max_accuracy_m, updated_by)
    values (coalesce(nullif(trim(p_office_name), ''), 'Main Office'), v_geom, p_max_accuracy_m, auth.uid())
    returning id into v_id;
  else
    update public.office_geofences set office_name = coalesce(nullif(trim(p_office_name), ''), 'Main Office'),
      boundary = v_geom, max_accuracy_m = p_max_accuracy_m, is_active = true,
      updated_by = auth.uid(), updated_at = now() where id = v_id;
  end if;
  return v_id;
end;
$$;

create or replace function public.record_attendance(
  p_action public.attendance_action,
  p_lat double precision,
  p_lng double precision,
  p_accuracy_m double precision,
  p_captured_at timestamptz
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_fence public.office_geofences%rowtype;
  v_point extensions.geometry;
  v_session public.attendance_sessions%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if v_user is null then raise exception 'Please sign in first' using errcode = '28000'; end if;
  select * into v_profile from public.profiles where id = v_user and is_active = true;
  if not found then raise exception 'Your employee account is inactive or not configured'; end if;
  if p_lat is null or p_lng is null or p_accuracy_m is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'A valid GPS position is required';
  end if;
  if p_accuracy_m <= 0 then raise exception 'GPS accuracy is invalid'; end if;
  if p_captured_at is null or abs(extract(epoch from (v_now - p_captured_at))) > 45 then
    raise exception 'Location reading is too old. Please retry';
  end if;
  select * into v_fence from public.office_geofences where is_active = true order by updated_at desc limit 1;
  if not found then raise exception 'Office boundary has not been configured by the administrator'; end if;
  if p_accuracy_m > v_fence.max_accuracy_m then
    raise exception 'GPS accuracy is too low (±% m). Move near a window or outdoors and retry.', round(p_accuracy_m)::int;
  end if;
  v_point := extensions.ST_SetSRID(extensions.ST_MakePoint(p_lng, p_lat), 4326);
  -- Strict fail-closed test: reported point must be inside and its reported
  -- accuracy radius must not reach/cross the polygon boundary.
  if not extensions.ST_Covers(v_fence.boundary, v_point)
     or extensions.ST_Distance(v_point::extensions.geography, extensions.ST_Boundary(v_fence.boundary)::extensions.geography) <= p_accuracy_m then
    raise exception 'You appear to be outside the permitted office boundary. No attendance was recorded.';
  end if;

  if p_action = 'punch_in' then
    if exists(select 1 from public.attendance_sessions where employee_id = v_user and punch_out_at is null) then
      raise exception 'You are already punched in';
    end if;
    insert into public.attendance_sessions(employee_id, punch_in_at, punch_in_lat, punch_in_lng, punch_in_accuracy_m)
    values (v_user, v_now, p_lat, p_lng, p_accuracy_m) returning * into v_session;
    return jsonb_build_object('success', true, 'action', 'punch_in', 'record_id', v_session.id, 'recorded_at', v_session.punch_in_at);
  elsif p_action = 'punch_out' then
    select * into v_session from public.attendance_sessions
      where employee_id = v_user and punch_out_at is null order by punch_in_at desc limit 1 for update;
    if not found then raise exception 'You do not have an open attendance session'; end if;
    update public.attendance_sessions set punch_out_at = v_now, punch_out_lat = p_lat,
      punch_out_lng = p_lng, punch_out_accuracy_m = p_accuracy_m where id = v_session.id returning * into v_session;
    return jsonb_build_object('success', true, 'action', 'punch_out', 'record_id', v_session.id, 'recorded_at', v_session.punch_out_at);
  else
    raise exception 'Unsupported attendance action';
  end if;
end;
$$;

revoke all on function public.save_office_geofence(text, jsonb, integer) from public;
revoke all on function public.record_attendance(public.attendance_action, double precision, double precision, double precision, timestamptz) from public;
grant execute on function public.save_office_geofence(text, jsonb, integer) to authenticated;
grant execute on function public.record_attendance(public.attendance_action, double precision, double precision, double precision, timestamptz) to authenticated;
revoke all on function public.current_app_role() from public;
grant execute on function public.current_app_role() to authenticated;

grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.office_geofences to authenticated;
grant select on public.attendance_sessions to authenticated;
