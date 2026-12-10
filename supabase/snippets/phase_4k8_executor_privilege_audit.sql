-- Phase 4K.8 read-only privilege inventory. Run against the target database
-- after migrations are applied. Every statement is SELECT-only.

-- 1. Role attributes and inherited memberships.
select r.rolname, r.rolcanlogin, r.rolinherit, r.rolsuper, r.rolcreatedb,
       r.rolcreaterole, r.rolreplication, r.rolbypassrls,
       pg_catalog.pg_get_userbyid(r.oid) as role_name
from pg_catalog.pg_roles r
where r.rolname in ('employee_admin_executor','attendance_executor',
                    'service_role','authenticated','anon')
order by r.rolname;

select parent.rolname as granted_role, member.rolname as member_role,
       m.admin_option
from pg_catalog.pg_auth_members m
join pg_catalog.pg_roles parent on parent.oid=m.roleid
join pg_catalog.pg_roles member on member.oid=m.member
where member.rolname in ('employee_admin_executor','attendance_executor',
                         'service_role','authenticated','anon')
order by member_role, granted_role;

-- 2. Effective function EXECUTE set for each database login/role, including
-- privileges inherited through membership. PUBLIC ACLs are shown separately.
select r.rolname as checked_role, n.nspname as schema_name,
       p.proname as function_name,
       pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_arguments,
       pg_catalog.pg_get_userbyid(p.proowner) as owner,
       p.prosecdef as security_definer,
       p.proconfig as function_settings,
       pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') as can_execute,
       pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE') as schema_usable,
       pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE')
         and pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE') as callable_by_role,
       exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl,
           pg_catalog.acldefault('f',p.proowner))) a
         where a.grantee=0 and a.privilege_type='EXECUTE'
       ) as public_execute_acl,
       p.proacl as explicit_acl
from pg_catalog.pg_roles r
cross join pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid=p.pronamespace
where r.rolname in ('employee_admin_executor','attendance_executor',
                    'service_role','authenticated','anon')
  and n.nspname in ('public','graphql_public','reporting_private','device_private',
                    'employee_admin_private','extensions','auth')
  and pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE')
order by checked_role,schema_name,function_name,identity_arguments;

-- Raw function ACL entries, including PUBLIC and grant options.
select n.nspname as schema_name,p.proname as function_name,
       pg_catalog.pg_get_function_identity_arguments(p.oid) as identity_arguments,
       pg_catalog.pg_get_userbyid(p.proowner) as owner,
       case when a.grantee=0 then 'PUBLIC' else grantee.rolname end as grantee,
       a.privilege_type,a.is_grantable,p.prosecdef as security_definer,
       p.proconfig as function_settings
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid=p.pronamespace
cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,
  pg_catalog.acldefault('f',p.proowner))) a
left join pg_catalog.pg_roles grantee on grantee.oid=a.grantee
where n.nspname in ('public','graphql_public','reporting_private','device_private',
                    'employee_admin_private','extensions','auth')
order by schema_name,function_name,identity_arguments,grantee;

-- 3. Schema USAGE/CREATE (effective role checks and raw PUBLIC ACL entries).
select r.rolname as checked_role,n.nspname as schema_name,
       pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE') as can_use,
       pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') as can_create,
       n.nspacl as schema_acl
from pg_catalog.pg_roles r
cross join pg_catalog.pg_namespace n
where r.rolname in ('employee_admin_executor','attendance_executor',
                    'service_role','authenticated','anon')
  and n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private','extensions','auth')
order by checked_role,schema_name;

select n.nspname as schema_name,
       case when a.grantee=0 then 'PUBLIC' else grantee.rolname end as grantee,
       a.privilege_type,a.is_grantable
from pg_catalog.pg_namespace n
cross join lateral pg_catalog.aclexplode(coalesce(n.nspacl,
  pg_catalog.acldefault('n',n.nspowner))) a
left join pg_catalog.pg_roles grantee on grantee.oid=a.grantee
where n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private','extensions','auth')
order by schema_name,grantee,privilege_type;

-- 4. Effective table and sequence privileges, plus raw explicit ACL entries.
select r.rolname as checked_role,n.nspname as schema_name,c.relname,
       c.relkind,
       pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT') as can_select,
       pg_catalog.has_table_privilege(r.oid,c.oid,'INSERT') as can_insert,
       pg_catalog.has_table_privilege(r.oid,c.oid,'UPDATE') as can_update,
       pg_catalog.has_table_privilege(r.oid,c.oid,'DELETE') as can_delete,
       pg_catalog.has_table_privilege(r.oid,c.oid,'TRUNCATE') as can_truncate,
       c.relacl
from pg_catalog.pg_roles r
cross join pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
where r.rolname in ('employee_admin_executor','attendance_executor',
                    'service_role','authenticated','anon')
  and n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private')
  and c.relkind in ('r','p','v','m','f')
  and (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT')
    or pg_catalog.has_table_privilege(r.oid,c.oid,'INSERT')
    or pg_catalog.has_table_privilege(r.oid,c.oid,'UPDATE')
    or pg_catalog.has_table_privilege(r.oid,c.oid,'DELETE')
    or pg_catalog.has_table_privilege(r.oid,c.oid,'TRUNCATE'))
order by checked_role,schema_name,c.relname;

select n.nspname as schema_name,c.relname,
       case when a.grantee=0 then 'PUBLIC' else grantee.rolname end as grantee,
       a.privilege_type,a.is_grantable
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
cross join lateral pg_catalog.aclexplode(coalesce(c.relacl,
  pg_catalog.acldefault('r',c.relowner))) a
left join pg_catalog.pg_roles grantee on grantee.oid=a.grantee
where n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private')
  and c.relkind in ('r','p','v','m','f')
order by schema_name,c.relname,grantee,a.privilege_type;

select r.rolname as checked_role,n.nspname as schema_name,c.relname,
       pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE') as can_use,
       pg_catalog.has_sequence_privilege(r.oid,c.oid,'SELECT') as can_select,
       pg_catalog.has_sequence_privilege(r.oid,c.oid,'UPDATE') as can_update,
       c.relacl
from pg_catalog.pg_roles r
cross join pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
where r.rolname in ('employee_admin_executor','attendance_executor',
                    'service_role','authenticated','anon')
  and n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private')
  and c.relkind='S'
  and (pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE')
    or pg_catalog.has_sequence_privilege(r.oid,c.oid,'SELECT')
    or pg_catalog.has_sequence_privilege(r.oid,c.oid,'UPDATE'))
order by checked_role,schema_name,c.relname;

select n.nspname as schema_name,c.relname,
       case when a.grantee=0 then 'PUBLIC' else grantee.rolname end as grantee,
       a.privilege_type,a.is_grantable
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid=c.relnamespace
cross join lateral pg_catalog.aclexplode(coalesce(c.relacl,
  pg_catalog.acldefault('S',c.relowner))) a
left join pg_catalog.pg_roles grantee on grantee.oid=a.grantee
where n.nspname in ('public','reporting_private','device_private',
                    'employee_admin_private')
  and c.relkind='S'
order by schema_name,c.relname,grantee,a.privilege_type;

-- 5. Default function/table/sequence privileges that will affect future
-- objects. NULL grantee represents PUBLIC in the ACL expansion.
select pg_catalog.pg_get_userbyid(d.defaclrole) as object_owner,
       coalesce(n.nspname,'<all schemas>') as schema_name,
       d.defaclobjtype,
       case when a.grantee=0 then 'PUBLIC' else grantee.rolname end as grantee,
       a.privilege_type,a.is_grantable
from pg_catalog.pg_default_acl d
left join pg_catalog.pg_namespace n on n.oid=d.defaclnamespace
cross join lateral pg_catalog.aclexplode(d.defaclacl) a
left join pg_catalog.pg_roles grantee on grantee.oid=a.grantee
where n.nspname is null or n.nspname in ('public','reporting_private',
                                         'device_private','employee_admin_private')
order by object_owner,schema_name,d.defaclobjtype,grantee,a.privilege_type;

-- 6. Confirm the scoped API owner, definer flag, fixed search_path, and ACL.
select p.oid::regprocedure as function_signature,
       pg_catalog.pg_get_userbyid(p.proowner) as owner,
       p.prosecdef as security_definer,p.proconfig as function_settings,
       p.proacl,
       pg_catalog.has_function_privilege('employee_admin_executor',p.oid,'EXECUTE') as executor_can_execute,
       pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE') as service_role_can_execute,
       pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_can_execute,
       pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE') as anon_can_execute
from pg_catalog.pg_proc p
where p.oid='public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)'::regprocedure;
