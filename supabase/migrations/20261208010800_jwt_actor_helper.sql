create or replace function reporting_private.current_actor_id()
returns uuid
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid
$$;
alter function reporting_private.current_actor_id() owner to report_api_owner;
revoke all on function reporting_private.current_actor_id() from public, anon, authenticated, report_worker;
grant execute on function reporting_private.current_actor_id() to report_api_owner;

-- The earlier function bodies were already installed locally; replace their
-- auth.uid() references with the equivalent verified PostgREST JWT subject.
do $replace_actor$
declare
  v_function record;
  v_definition text;
begin
  for v_function in
    select p.oid
      from pg_proc p
     where p.pronamespace = 'reporting_private'::regnamespace
       and p.prosecdef
       and p.prosrc like '%auth.uid()%'
  loop
    v_definition := pg_get_functiondef(v_function.oid);
    execute replace(v_definition, 'auth.uid()', 'reporting_private.current_actor_id()');
  end loop;
end
$replace_actor$;
