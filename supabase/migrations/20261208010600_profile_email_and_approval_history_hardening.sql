-- Preserve admin profile editing while forcing email changes through the
-- audited RPC, which revokes approvals and suppresses queued deliveries.
revoke update on public.profiles from authenticated;
grant update (full_name, department, role, is_active) on public.profiles to authenticated;

-- Approval events and grant records are append-only; revocation is represented
-- by a new event rather than mutation or deletion of prior evidence.
revoke update, delete on reporting_private.inactive_email_approval_events from report_api_owner;
revoke update, delete on reporting_private.inactive_email_approval_grants from report_api_owner;

create function reporting_private.reject_approval_history_mutation()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog
as $$
begin
  raise exception 'Approval history is append-only' using errcode = '55000';
end;
$$;
alter function reporting_private.reject_approval_history_mutation() owner to report_api_owner;
create trigger inactive_email_approval_events_append_only
before update or delete on reporting_private.inactive_email_approval_events
for each row execute function reporting_private.reject_approval_history_mutation();
create trigger inactive_email_approval_grants_append_only
before update or delete on reporting_private.inactive_email_approval_grants
for each row execute function reporting_private.reject_approval_history_mutation();
revoke all on function reporting_private.reject_approval_history_mutation() from public, anon, authenticated, report_worker;
