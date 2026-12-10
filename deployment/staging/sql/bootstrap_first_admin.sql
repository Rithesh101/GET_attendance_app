\set ON_ERROR_STOP on

-- Run only on a verified, fresh staging project as session_user=current_user=postgres.
-- Replace all five placeholders. Do not put a password, token, or DSN in this file.
BEGIN;

CREATE TEMP TABLE bootstrap_first_admin_args (
  singleton boolean primary key check (singleton is true),
  auth_user_id uuid not null,
  expected_email text not null,
  full_name text not null,
  department text not null,
  change_reference text not null
) ON COMMIT DROP;

INSERT INTO pg_temp.bootstrap_first_admin_args
  (singleton, auth_user_id, expected_email, full_name, department, change_reference)
VALUES
  (true,
   'REPLACE_WITH_STAGING_AUTH_USER_UUID',
   'REPLACE_WITH_CONFIRMED_STAGING_EMAIL',
   'REPLACE_WITH_ADMIN_FULL_NAME',
   'REPLACE_WITH_DEPARTMENT',
   'REPLACE_WITH_APPROVED_CHANGE_REFERENCE');

DO $bootstrap$
DECLARE
  v_args pg_temp.bootstrap_first_admin_args%rowtype;
  v_auth_email text;
  v_confirmed_at timestamptz;
  v_profile_id uuid;
BEGIN
  IF session_user <> 'postgres' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Initial administrator provisioning requires the postgres owner session'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(772014, 1);

  SELECT * INTO STRICT v_args FROM pg_temp.bootstrap_first_admin_args;
  IF v_args.auth_user_id IS NULL
     OR nullif(btrim(v_args.expected_email), '') IS NULL
     OR nullif(btrim(v_args.full_name), '') IS NULL
     OR length(btrim(v_args.full_name)) > 120
     OR length(v_args.department) > 120
     OR nullif(btrim(v_args.change_reference), '') IS NULL
     OR length(btrim(v_args.change_reference)) > 200 THEN
    RAISE EXCEPTION 'Initial administrator provisioning arguments are invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT lower(btrim(u.email)), u.email_confirmed_at
    INTO v_auth_email, v_confirmed_at
    FROM auth.users AS u
   WHERE u.id = v_args.auth_user_id;
  IF NOT FOUND OR v_confirmed_at IS NULL OR v_auth_email IS NULL THEN
    RAISE EXCEPTION 'The specified staging Auth identity is missing or unconfirmed'
      USING ERRCODE = '42501';
  END IF;
  IF v_auth_email <> lower(btrim(v_args.expected_email)) THEN
    RAISE EXCEPTION 'The confirmed Auth email does not match the approved staging identity'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles) THEN
    RAISE EXCEPTION 'Initial administrator provisioning requires an empty profiles table'
      USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM employee_admin_private.staging_admin_bootstrap_audit) THEN
    RAISE EXCEPTION 'Initial administrator bootstrap has already been recorded'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.profiles (id, full_name, email, department, role, is_active)
  VALUES (v_args.auth_user_id, btrim(v_args.full_name), v_auth_email,
          v_args.department, 'admin', true)
  RETURNING id INTO v_profile_id;

  INSERT INTO employee_admin_private.staging_admin_bootstrap_audit
    (singleton, event_type, auth_user_id, profile_id, normalized_email,
     actor_session_user, actor_current_user, change_reference)
  VALUES
    (true, 'initial_admin_created', v_args.auth_user_id, v_profile_id, v_auth_email,
     session_user, current_user, btrim(v_args.change_reference));
END
$bootstrap$;

COMMIT;
