-- Device-bound attendance security. Existing attendance history is untouched.
create schema if not exists device_private;
revoke all on schema device_private from public, anon, authenticated;

create type device_private.enrollment_status as enum ('PENDING_APPROVAL','ACTIVE','REJECTED','REVOKED');
create type device_private.challenge_kind as enum ('registration','attendance');

create table device_private.employee_devices (
  id uuid primary key default gen_random_uuid(), employee_id uuid not null references public.profiles(id),
  credential_id text not null unique, public_key text not null, counter bigint not null default 0 check(counter >= 0),
  transports text[] not null default '{}', device_type text not null check(device_type = 'singleDevice'),
  backup_eligible boolean not null default false check(backup_eligible = false),
  backed_up boolean not null default false check(backed_up = false), device_label text not null,
  status device_private.enrollment_status not null default 'PENDING_APPROVAL', created_at timestamptz not null default now(),
  approved_at timestamptz, approved_by uuid references public.profiles(id), rejected_at timestamptz,
  rejected_by uuid references public.profiles(id), rejection_reason text, revoked_at timestamptz,
  revoked_by uuid references public.profiles(id), revocation_reason text, updated_at timestamptz not null default now()
);
create unique index one_active_device_per_employee on device_private.employee_devices(employee_id) where status='ACTIVE';
create unique index one_pending_device_per_employee on device_private.employee_devices(employee_id) where status='PENDING_APPROVAL';
create index employee_devices_employee_status_idx on device_private.employee_devices(employee_id,status,created_at desc);

create table device_private.registration_challenges (
  id uuid primary key default gen_random_uuid(), employee_id uuid not null references public.profiles(id),
  challenge text not null unique, expires_at timestamptz not null, consumed_at timestamptz,
  ceremony_state jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create table device_private.attendance_challenges (
  id uuid primary key default gen_random_uuid(), employee_id uuid not null references public.profiles(id),
  device_id uuid not null references device_private.employee_devices(id), action public.attendance_action not null,
  challenge text not null unique, expires_at timestamptz not null, consumed_at timestamptz,
  verification_result text, created_at timestamptz not null default now()
);
create index attendance_challenges_expiry_idx on device_private.attendance_challenges(expires_at) where consumed_at is null;
create table device_private.security_audit (
  id bigint generated always as identity primary key, employee_id uuid references public.profiles(id),
  device_id uuid references device_private.employee_devices(id), actor_id uuid references public.profiles(id),
  event_type text not null, detail text, created_at timestamptz not null default now()
);
revoke all on all tables in schema device_private from public, anon, authenticated;
alter table device_private.employee_devices enable row level security;
alter table device_private.registration_challenges enable row level security;
alter table device_private.attendance_challenges enable row level security;
alter table device_private.security_audit enable row level security;

-- Close the direct-RPC bypass as soon as device security is installed.
-- During enrollment, clients may use only record_attendance_enrollment(),
-- whose server-side device-state check permits GPS fallback only for users
-- without an approved/rejected/revoked device. The wrapper's SECURITY DEFINER
-- owner can still invoke record_attendance() internally.
revoke execute on function public.record_attendance(
  public.attendance_action, double precision, double precision,
  double precision, timestamptz
) from public, anon, authenticated, service_role;

create function public.device_security_status()
returns jsonb language plpgsql stable security definer set search_path=public,device_private,pg_temp as $$
declare u uuid:=auth.uid(); r jsonb;
begin
 if u is null then raise exception 'Sign in required' using errcode='28000'; end if;
 if public.current_app_role()='admin' then
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'employee_id',d.employee_id,'employee_name',p.full_name,'device_label',d.device_label,'status',d.status,'created_at',d.created_at,'approved_at',d.approved_at,'approved_by',d.approved_by,'approver_name',ap.full_name,'rejected_at',d.rejected_at,'rejected_by',d.rejected_by,'rejector_name',rp.full_name,'rejection_reason',d.rejection_reason,'revoked_at',d.revoked_at,'revoked_by',d.revoked_by,'revoker_name',vp.full_name,'revocation_reason',d.revocation_reason) order by d.created_at desc),'[]'::jsonb)
  into r from device_private.employee_devices d join public.profiles p on p.id=d.employee_id
   left join public.profiles ap on ap.id=d.approved_by left join public.profiles rp on rp.id=d.rejected_by left join public.profiles vp on vp.id=d.revoked_by;
 else
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'device_label',d.device_label,'status',d.status,'created_at',d.created_at,'approved_at',d.approved_at,'rejection_reason',d.rejection_reason,'revoked_at',d.revoked_at) order by d.created_at desc),'[]'::jsonb)
  into r from device_private.employee_devices d where d.employee_id=u;
 end if; return r;
end $$;

create function public.manage_employee_device(p_device_id uuid,p_action text,p_reason text default null)
returns void language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare u uuid:=auth.uid(); d device_private.employee_devices%rowtype;
begin
 if u is null or public.current_app_role()<>'admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
 select * into d from device_private.employee_devices where id=p_device_id for update;
 if not found then raise exception 'Device request not found'; end if;
 if not exists(select 1 from public.profiles where id=d.employee_id and is_active) then raise exception 'The employee account is inactive'; end if;
 if p_action='approve' and d.status='PENDING_APPROVAL' then
  with revoked as (
   update device_private.employee_devices set status='REVOKED',revoked_at=now(),revoked_by=u,revocation_reason='Replaced by an administrator-approved device',updated_at=now()
    where employee_id=d.employee_id and status='ACTIVE' and id<>d.id returning employee_id,id
  ) insert into device_private.security_audit(employee_id,device_id,actor_id,event_type,detail)
    select employee_id,id,u,'device_replaced','Replaced by administrator-approved enrollment' from revoked;
  update device_private.employee_devices set status='ACTIVE',approved_at=now(),approved_by=u,updated_at=now() where id=d.id;
 elsif p_action='reject' and d.status='PENDING_APPROVAL' and length(trim(coalesce(p_reason,'')))>0 then
  update device_private.employee_devices set status='REJECTED',rejected_at=now(),rejected_by=u,rejection_reason=left(trim(p_reason),500),updated_at=now() where id=d.id;
 elsif p_action='revoke' and d.status='ACTIVE' and length(trim(coalesce(p_reason,'')))>0 then
  update device_private.employee_devices set status='REVOKED',revoked_at=now(),revoked_by=u,revocation_reason=left(trim(p_reason),500),updated_at=now() where id=d.id;
 else raise exception 'Invalid device action or state'; end if;
 insert into device_private.security_audit(employee_id,device_id,actor_id,event_type,detail) values(d.employee_id,d.id,u,'admin_'||p_action,left(trim(coalesce(p_reason,'')),500));
end $$;

-- These RPCs are exclusively callable with the server-side service-role key.
create function public.device_server_store_registration(p_user uuid,p_challenge_id uuid,p_credential jsonb,p_label text)
returns uuid language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare c device_private.registration_challenges%rowtype; did uuid;
begin
 if not exists(select 1 from public.profiles where id=p_user and is_active) then raise exception 'Active employee account required'; end if;
 select * into c from device_private.registration_challenges where id=p_challenge_id and employee_id=p_user and consumed_at is null and expires_at>now() for update;
 if not found then raise exception 'Registration challenge invalid or expired'; end if;
 if exists(select 1 from device_private.employee_devices where employee_id=p_user and status='PENDING_APPROVAL') then raise exception 'A device registration is already pending'; end if;
 insert into device_private.employee_devices(employee_id,credential_id,public_key,counter,transports,device_type,backup_eligible,backed_up,device_label)
 values(p_user,p_credential->>'id',p_credential->>'publicKey',coalesce((p_credential->>'counter')::bigint,0),coalesce(array(select jsonb_array_elements_text(p_credential->'transports')),'{}'), 'singleDevice',coalesce((p_credential->>'backupEligible')::boolean,false),coalesce((p_credential->>'backedUp')::boolean,false),left(trim(p_label),80)) returning id into did;
 update device_private.registration_challenges set consumed_at=now() where id=c.id;
 insert into device_private.security_audit(employee_id,device_id,event_type) values(p_user,did,'enrollment_request'); return did;
end $$;

create function public.device_server_issue_challenge(p_user uuid,p_kind text,p_action public.attendance_action default null)
returns jsonb language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare d device_private.employee_devices%rowtype; cid uuid:=gen_random_uuid(); ch text:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
begin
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
 end if; raise exception 'Unsupported challenge type';
end $$;

create function public.device_server_registration_challenge(p_user uuid,p_challenge_id uuid)
returns jsonb language sql security definer set search_path=public,device_private,pg_temp as $$
 select jsonb_build_object('id',id,'employee_id',employee_id,'challenge',challenge,'expires_at',expires_at)
 from device_private.registration_challenges where id=p_challenge_id and employee_id=p_user and consumed_at is null and expires_at>now()
$$;

create function public.device_server_profile(p_user uuid)
returns jsonb language sql security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('id',id,'full_name',full_name,'is_active',is_active,'role',role)
 from public.profiles where id=p_user
$$;

create function public.device_server_credential(p_user uuid,p_device_id uuid)
returns jsonb language sql security definer set search_path=public,device_private,pg_temp as $$
 select jsonb_build_object('id',id,'employee_id',employee_id,'credential_id',credential_id,'public_key',public_key,'counter',counter,'transports',transports,'status',status)
 from device_private.employee_devices where id=p_device_id and employee_id=p_user
$$;

create function public.device_server_attendance_challenge(p_user uuid,p_challenge_id uuid)
returns jsonb language sql security definer set search_path=public,device_private,pg_temp as $$
 select jsonb_build_object('id',id,'employee_id',employee_id,'device_id',device_id,'action',action,'challenge',challenge,'expires_at',expires_at,'consumed_at',consumed_at)
 from device_private.attendance_challenges where id=p_challenge_id and employee_id=p_user
$$;

create function public.device_server_audit(p_user uuid,p_event text,p_detail text default null)
returns void language plpgsql security definer set search_path=public,device_private,pg_temp as $$
begin
 insert into device_private.security_audit(employee_id,event_type,detail) values(p_user,left(p_event,80),left(p_detail,500));
end $$;

create function public.device_server_fail_challenge(p_user uuid,p_challenge_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare d uuid;
begin
 update device_private.attendance_challenges set consumed_at=coalesce(consumed_at,now()),verification_result='failed'
  where id=p_challenge_id and employee_id=p_user returning device_id into d;
 insert into device_private.security_audit(employee_id,device_id,event_type,detail) values(p_user,d,'auth_failed',left(coalesce(p_reason,'verification failed'),300));
end $$;

create function public.device_server_commit_attendance(p_user uuid,p_challenge_id uuid,p_action public.attendance_action,p_lat double precision,p_lng double precision,p_accuracy double precision,p_captured_at timestamptz,p_new_counter bigint)
returns jsonb language plpgsql security definer set search_path=public,device_private,pg_temp as $$
declare c device_private.attendance_challenges%rowtype; d device_private.employee_devices%rowtype; result jsonb;
begin
 select * into c from device_private.attendance_challenges where id=p_challenge_id for update;
 if not found or c.employee_id<>p_user or c.action<>p_action or c.consumed_at is not null or c.expires_at<=now() then raise exception 'Attendance authorization expired or invalid'; end if;
 select * into d from device_private.employee_devices where id=c.device_id and employee_id=p_user for update;
 if not found or d.status<>'ACTIVE' then raise exception 'Device is not active'; end if;
 -- Counter update is monotonic when authenticator supports it (zero is allowed).
 if p_new_counter>0 and d.counter>0 and p_new_counter<=d.counter then raise exception 'Authenticator counter did not advance'; end if;
 update device_private.attendance_challenges set consumed_at=now(),verification_result='verified' where id=c.id;
 update device_private.employee_devices set counter=greatest(counter,p_new_counter),updated_at=now() where id=d.id;
 perform set_config('request.jwt.claim.sub',p_user::text,true);
 result:=public.record_attendance(p_action,p_lat,p_lng,p_accuracy,p_captured_at);
 return result;
end $$;

revoke all on function public.device_security_status() from public,anon;
revoke all on function public.manage_employee_device(uuid,text,text) from public,anon;
revoke all on function public.device_server_store_registration(uuid,uuid,jsonb,text) from public,anon,authenticated;
revoke all on function public.device_server_issue_challenge(uuid,text,public.attendance_action) from public,anon,authenticated;
revoke all on function public.device_server_profile(uuid) from public,anon,authenticated;
revoke all on function public.device_server_registration_challenge(uuid,uuid) from public,anon,authenticated;
revoke all on function public.device_server_credential(uuid,uuid) from public,anon,authenticated;
revoke all on function public.device_server_attendance_challenge(uuid,uuid) from public,anon,authenticated;
revoke all on function public.device_server_audit(uuid,text,text) from public,anon,authenticated;
revoke all on function public.device_server_fail_challenge(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint) from public,anon,authenticated;
grant execute on function public.device_security_status() to authenticated;
grant execute on function public.manage_employee_device(uuid,text,text) to authenticated;
grant execute on function public.device_server_store_registration(uuid,uuid,jsonb,text) to service_role;
grant execute on function public.device_server_issue_challenge(uuid,text,public.attendance_action) to service_role;
grant execute on function public.device_server_profile(uuid) to service_role;
grant execute on function public.device_server_registration_challenge(uuid,uuid) to service_role;
grant execute on function public.device_server_credential(uuid,uuid) to service_role;
grant execute on function public.device_server_attendance_challenge(uuid,uuid) to service_role;
grant execute on function public.device_server_audit(uuid,text,text) to service_role;
grant execute on function public.device_server_fail_challenge(uuid,uuid,text) to service_role;
grant execute on function public.device_server_commit_attendance(uuid,uuid,public.attendance_action,double precision,double precision,double precision,timestamptz,bigint) to service_role;
