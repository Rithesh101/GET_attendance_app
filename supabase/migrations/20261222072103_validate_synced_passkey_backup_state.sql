create or replace function public.device_server_store_registration(
  p_user uuid,
  p_challenge_id uuid,
  p_credential jsonb,
  p_label text
) returns uuid
language plpgsql
security definer
set search_path = public, device_private, pg_temp
as $function$
declare
  c device_private.registration_challenges%rowtype;
  did uuid;
  v_device_type text;
  v_backup_eligible boolean;
  v_backed_up boolean;
begin
  if not exists(select 1 from public.profiles where id=p_user and is_active) then
    raise exception 'Active employee account required';
  end if;
  if coalesce(p_credential->>'id','') = ''
     or coalesce(p_credential->>'publicKey','') = ''
     or coalesce(p_credential->>'counter','') !~ '^[0-9]+$' then
    raise exception 'Credential registration data is invalid';
  end if;
  v_device_type := p_credential->>'deviceType';
  v_backup_eligible := coalesce((p_credential->>'backupEligible')::boolean,false);
  v_backed_up := coalesce((p_credential->>'backedUp')::boolean,false);
  if v_device_type not in ('singleDevice','multiDevice')
     or (v_device_type='singleDevice' and (v_backup_eligible or v_backed_up))
     or (v_device_type='multiDevice' and not v_backup_eligible)
     or (v_backed_up and not v_backup_eligible) then
    raise exception 'Authenticator backup flags are inconsistent';
  end if;
  select * into c
    from device_private.registration_challenges
   where id=p_challenge_id and employee_id=p_user
     and consumed_at is null and expires_at>now()
   for update;
  if not found then raise exception 'Registration challenge invalid or expired'; end if;
  if exists(select 1 from device_private.employee_devices
             where employee_id=p_user and status='PENDING_APPROVAL') then
    raise exception 'A device registration is already pending';
  end if;
  insert into device_private.employee_devices(
    employee_id,credential_id,public_key,counter,transports,device_type,
    backup_eligible,backed_up,device_label
  )
  values(
    p_user,p_credential->>'id',p_credential->>'publicKey',
    (p_credential->>'counter')::bigint,
    coalesce(array(select jsonb_array_elements_text(p_credential->'transports')),'{}'),
    v_device_type,v_backup_eligible,v_backed_up,left(trim(p_label),80)
  ) returning id into did;
  update device_private.registration_challenges set consumed_at=now() where id=c.id;
  insert into device_private.security_audit(employee_id,device_id,event_type,detail)
  values(
    p_user,did,'enrollment_request',
    'credential_type='||v_device_type||
    '; backup_eligible='||v_backup_eligible::text||
    '; backed_up='||v_backed_up::text
  );
  return did;
end $function$;
