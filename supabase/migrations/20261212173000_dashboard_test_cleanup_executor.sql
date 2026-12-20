-- Guarded cleanup for disposable dashboard test identities.
-- Apply only to get-attendance-staging. Functions are operator-only:
-- EXECUTE is revoked from PUBLIC, anon, authenticated, and service_role.

begin;

create or replace function dashboard_test_private.cleanup_run(
  p_run_key text,
  p_execute boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, dashboard_test_private, public, auth
as $function$
declare
  v_run dashboard_test_private.seed_runs%rowtype;
  v_user_ids uuid[];
  v_profile_ids uuid[];
  v_session_count integer;
  v_blockers jsonb := '[]'::jsonb;
  v_fk record;
  v_count bigint;
  v_sql text;
  v_users integer := 0;
  v_sessions integer := 0;
begin
  select * into v_run
  from dashboard_test_private.seed_runs
  where run_key = p_run_key
  for update;

  if not found then
    raise exception 'Unknown dashboard test run key';
  end if;

  if v_run.status not in ('seeded', 'cleanup_pending', 'sessions_cleaned') then
    raise exception 'Run status % is not eligible for cleanup', v_run.status;
  end if;

  select coalesce(array_agg(auth_user_id), '{}'::uuid[]),
         coalesce(array_agg(profile_id) filter (where profile_id is not null), '{}'::uuid[])
    into v_user_ids, v_profile_ids
  from dashboard_test_private.seed_run_users
  where batch_id = v_run.id;

  if cardinality(v_user_ids) = 0 or cardinality(v_user_ids) > 10 then
    raise exception 'Expected between 1 and 10 registered test users';
  end if;

  -- Only disposable identities on the reserved .invalid domain are eligible.
  if exists (
    select 1 from dashboard_test_private.seed_run_users
    where batch_id = v_run.id
      and lower(split_part(email, '@', 2)) <> 'dashboard-test.invalid'
  ) then
    raise exception 'Cleanup refused: a registered email is outside dashboard-test.invalid';
  end if;

  -- Verify registry identity mapping is unchanged and profiles still match Auth.
  if exists (
    select 1
    from dashboard_test_private.seed_run_users su
    left join auth.users au on au.id = su.auth_user_id
    left join public.profiles p on p.id = su.profile_id
    where su.batch_id = v_run.id
      and (au.id is null or lower(au.email) <> lower(su.email)
           or su.profile_id is null or p.id is null)
  ) then
    raise exception 'Cleanup refused: registered Auth/profile mapping is missing or changed';
  end if;

  -- Registered session IDs must still belong to the registered test profiles.
  if exists (
    select 1
    from dashboard_test_private.seed_run_sessions rs
    left join public.attendance_sessions s on s.id = rs.session_id
    where rs.batch_id = v_run.id
      and (s.id is null or s.employee_id <> rs.employee_id
           or not (rs.employee_id = any(v_profile_ids)))
  ) then
    raise exception 'Cleanup refused: a registered session is missing or has changed ownership';
  end if;

  -- Never delete unregistered attendance history for these identities.
  select count(*) into v_session_count
  from public.attendance_sessions s
  where s.employee_id = any(v_profile_ids)
    and not exists (
      select 1 from dashboard_test_private.seed_run_sessions rs
      where rs.batch_id = v_run.id and rs.session_id = s.id
    );

  if v_session_count > 0 then
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object(
      'type', 'unregistered_attendance_sessions', 'count', v_session_count
    ));
  end if;

  -- Inspect every single-column FK into profiles/auth.users. Auth's own
  -- dependent tables and profiles itself are expected to cascade; all other
  -- references block deletion. Registered attendance sessions are removable.
  for v_fk in
    select
      rn.nspname as ref_schema,
      rc.relname as ref_table,
      rfn.nspname as target_schema,
      rfc.relname as target_table,
      ra.attname as ref_column,
      ta.attname as target_column,
      con.conname,
      cardinality(con.conkey) as key_count
    from pg_constraint con
    join pg_class rc on rc.oid = con.conrelid
    join pg_namespace rn on rn.oid = rc.relnamespace
    join pg_class rfc on rfc.oid = con.confrelid
    join pg_namespace rfn on rfn.oid = rfc.relnamespace
    join pg_attribute ra on ra.attrelid = rc.oid and ra.attnum = con.conkey[1]
    join pg_attribute ta on ta.attrelid = rfc.oid and ta.attnum = con.confkey[1]
    where con.contype = 'f'
      and ((rfn.nspname = 'public' and rfc.relname = 'profiles')
        or (rfn.nspname = 'auth' and rfc.relname = 'users'))
  loop
    if v_fk.key_count <> 1 then
      v_blockers := v_blockers || jsonb_build_array(jsonb_build_object(
        'type', 'unsupported_composite_foreign_key',
        'table', v_fk.ref_schema || '.' || v_fk.ref_table,
        'constraint', v_fk.conname
      ));
      continue;
    end if;

    if v_fk.ref_schema = 'auth' then
      continue;
    end if;

    if v_fk.target_schema = 'public'
       and v_fk.target_table = 'profiles'
       and v_fk.ref_schema = 'public'
       and v_fk.ref_table in ('profiles', 'attendance_sessions') then
      continue;
    end if;

    if v_fk.target_schema = 'auth'
       and v_fk.target_table = 'users'
       and v_fk.ref_schema = 'public'
       and v_fk.ref_table = 'profiles' then
      continue;
    end if;

    v_sql := format(
      'select count(*) from %I.%I r join %I.%I t on r.%I = t.%I where t.id = any($1)',
      v_fk.ref_schema, v_fk.ref_table,
      v_fk.target_schema, v_fk.target_table,
      v_fk.ref_column, v_fk.target_column
    );
    execute v_sql into v_count using
      case when v_fk.target_schema = 'auth' then v_user_ids else v_profile_ids end;

    if v_count > 0 then
      v_blockers := v_blockers || jsonb_build_array(jsonb_build_object(
        'type', 'foreign_key_reference',
        'table', v_fk.ref_schema || '.' || v_fk.ref_table,
        'constraint', v_fk.conname,
        'count', v_count
      ));
    end if;
  end loop;

  if jsonb_array_length(v_blockers) > 0 then
    update dashboard_test_private.seed_runs
       set status = 'cleanup_pending',
           notes = coalesce(notes || E'\n', '') || 'Cleanup blocked at ' || now()::text
     where id = v_run.id;

    return jsonb_build_object(
      'status', 'blocked',
      'run_key', p_run_key,
      'would_delete_users', 0,
      'would_delete_registered_sessions',
        (select count(*) from dashboard_test_private.seed_run_sessions where batch_id = v_run.id),
      'blockers', v_blockers
    );
  end if;

  if not p_execute then
    return jsonb_build_object(
      'status', 'preview_safe',
      'run_key', p_run_key,
      'would_delete_users', cardinality(v_user_ids),
      'would_delete_registered_sessions',
        (select count(*) from dashboard_test_private.seed_run_sessions where batch_id = v_run.id),
      'blockers', v_blockers
    );
  end if;

  -- Delete only exact session IDs recorded by this seed batch.
  delete from public.attendance_sessions s
  using dashboard_test_private.seed_run_sessions rs
  where rs.batch_id = v_run.id and s.id = rs.session_id;
  get diagnostics v_sessions = row_count;

  -- Delete only Auth identities registered to this batch; profiles cascade
  -- only after all external profile references have passed the checks above.
  delete from auth.users where id = any(v_user_ids);
  get diagnostics v_users = row_count;

  if v_users <> cardinality(v_user_ids) then
    raise exception 'Cleanup aborted: deleted Auth identity count did not match registry';
  end if;

  update dashboard_test_private.seed_runs
     set status = 'cleaned', cleaned_at = now(),
         notes = coalesce(notes || E'\n', '') || 'Cleaned ' || v_users ||
                 ' test users and ' || v_sessions || ' registered sessions at ' || now()::text
   where id = v_run.id;

  return jsonb_build_object(
    'status', 'cleaned',
    'run_key', p_run_key,
    'deleted_users', v_users,
    'deleted_registered_sessions', v_sessions
  );
end;
$function$;

revoke all on function dashboard_test_private.cleanup_run(text, boolean)
  from public, anon, authenticated, service_role;

commit;

-- Operator workflow in the Supabase SQL Editor (staging project only):
-- Preview:  select dashboard_test_private.cleanup_run('dashboard-demo-YYYY-MM-DD-01', false);
-- Execute:  select dashboard_test_private.cleanup_run('dashboard-demo-YYYY-MM-DD-01', true);
-- Do not execute until the preview returns status = preview_safe.
