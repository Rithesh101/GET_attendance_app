-- Remove default function exposure, then grant only the intended entry points.
revoke all on all functions in schema reporting_private from public, anon, authenticated, report_worker;
revoke all on function public.change_designated_admin(uuid, text) from public, anon;
revoke all on function public.grant_inactive_email_approval(uuid, text) from public, anon;
revoke all on function public.revoke_inactive_email_approval(uuid, text) from public, anon;
revoke all on function public.change_profile_email(uuid, text, text) from public, anon;
revoke all on function public.authorize_historical_period(text, date, date, text) from public, anon;

grant execute on function public.change_designated_admin(uuid, text) to authenticated;
grant execute on function public.grant_inactive_email_approval(uuid, text) to authenticated;
grant execute on function public.revoke_inactive_email_approval(uuid, text) to authenticated;
grant execute on function public.change_profile_email(uuid, text, text) to authenticated;
grant execute on function public.authorize_historical_period(text, date, date, text) to authenticated;

grant execute on function reporting_private.reconcile_due_periods() to report_worker;
grant execute on function reporting_private.claim_next_delivery(integer) to report_worker;
grant execute on function reporting_private.validate_claimed_recipient(uuid, uuid) to report_worker;
grant execute on function reporting_private.fetch_claimed_employee_rows(uuid, uuid) to report_worker;
grant execute on function reporting_private.fetch_claimed_admin_rows(uuid, uuid) to report_worker;
grant execute on function reporting_private.begin_smtp_attempt(uuid, uuid) to report_worker;
grant execute on function reporting_private.record_delivery_result(uuid, uuid, reporting_private.smtp_result, text, text, integer) to report_worker;
grant execute on function reporting_private.release_smtp_guard(uuid, uuid) to report_worker;
grant execute on function reporting_private.recover_expired_claims() to report_worker;

-- Profile email edits must pass through the audited, approval-revoking RPC.
revoke update (email) on public.profiles from authenticated;
