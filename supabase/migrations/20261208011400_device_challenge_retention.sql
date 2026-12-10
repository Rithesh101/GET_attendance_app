-- Keep short-lived challenge and security-audit tables bounded while retaining
-- device lifecycle history. Purging happens opportunistically on challenge issue.
create index if not exists registration_challenges_expiry_idx
  on device_private.registration_challenges(expires_at);
create index if not exists device_security_audit_created_idx
  on device_private.security_audit(created_at);

create or replace function public.device_server_issue_challenge(p_user uuid,p_kind text,p_action public.attendance_action default null)
returns jsonb language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare d device_private.employee_devices%rowtype; cid uuid:=gen_random_uuid(); ch text:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
begin
 delete from device_private.registration_challenges where expires_at < now()-interval '30 days';
 delete from device_private.attendance_challenges where expires_at < now()-interval '30 days';
 delete from device_private.security_audit where created_at < now()-interval '400 days';
 if not exists(select 1 from public.profiles where id=p_user and is_active) then raise exception 'Active employee account required'; end if;
 if (select count(*) from device_private.security_audit where employee_id=p_user and event_type='auth_failed' and created_at>now()-interval '15 minutes')>=8 then
  insert into device_private.security_audit(employee_id,event_type,detail) values(p_user,'rate_limited','Attendance verification temporarily throttled');
  raise exception 'Too many failed device checks. Wait 15 minutes or contact the administrator.';
 end if;
 if p_kind='registration' then
  if exists(select 1 from device_private.employee_devices where employee_id=p_user and status='PENDING_APPROVAL') then raise exception 'A device registration is already pending'; end if;
  insert into device_private.registration_challenges(id,employee_id,challenge,expires_at) values(cid,p_user,ch,now()+interval '5 minutes');
  if exists(select 1 from device_private.employee_devices where employee_id=p_user and status='ACTIVE') then
   insert into device_private.security_audit(employee_id,event_type,detail) values(p_user,'replacement_request','Employee started a replacement-device enrollment');
  end if;
  return jsonb_build_object('id',cid,'challenge',ch);
 elsif p_kind='attendance' then
  select * into d from device_private.employee_devices where employee_id=p_user and status='ACTIVE' for update;
  if not found then raise exception 'No approved active device'; end if;
  insert into device_private.attendance_challenges(id,employee_id,device_id,action,challenge,expires_at) values(cid,p_user,d.id,p_action,ch,now()+interval '2 minutes');
  return jsonb_build_object('id',cid,'challenge',ch,'device_id',d.id,'credential_id',d.credential_id,'public_key',d.public_key,'counter',d.counter,'transports',d.transports);
 end if;
 raise exception 'Unsupported challenge type';
end $$;
