-- Team reports go to every active admin. Designated-admin authority remains
-- reserved for control-plane actions; it is not a report-recipient restriction.
do $migration$
declare v_def text; v_start integer; v_end integer;
begin
 select pg_get_functiondef('reporting_private.enqueue_period(reporting_private.report_type,date,date,uuid)'::regprocedure) into v_def;
 v_start := position('  select c.profile_id into v_admin_id' in v_def);
 v_end := position('  return v_count + v_rows_changed;' in v_def);
 if v_start=0 or v_end=0 then raise exception 'Unexpected enqueue_period definition'; end if;
 v_def := substring(v_def from 1 for v_start-1) || $replacement$
  for v_person in
    select p.id, p.email from public.profiles p
     where p.role='admin' and p.is_active is true order by p.id
  loop
    perform reporting_private.set_report_context(v_person.id, false);
    v_key := p_report_type::text || '|admin_team|' || v_person.id::text || '|' || p_period_start_date::text || '|' || p_period_end_date::text;
    insert into reporting_private.report_deliveries (
      report_type, delivery_scope, period_start, period_end, recipient_profile_id,
      recipient_email_snapshot, delivery_status, idempotency_key, authorization_id
    ) values (p_report_type,'admin_team',v_start,v_end,v_person.id,v_person.email,'pending',v_key,p_authorization_id)
    on conflict (report_type,delivery_scope,period_start,period_end,recipient_profile_id)
    do update set
      recipient_email_snapshot = case when reporting_private.report_deliveries.delivery_status in ('pending','retryable_failed','suppressed')
        then excluded.recipient_email_snapshot else reporting_private.report_deliveries.recipient_email_snapshot end,
      delivery_status = case when reporting_private.report_deliveries.delivery_status='suppressed'
        and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed','email_changed','admin_inactive')
        then 'pending'::reporting_private.delivery_status else reporting_private.report_deliveries.delivery_status end,
      suppression_reason = case when reporting_private.report_deliveries.delivery_status='suppressed'
        and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed','email_changed','admin_inactive')
        then null else reporting_private.report_deliveries.suppression_reason end,
      next_attempt_at = case when reporting_private.report_deliveries.delivery_status='suppressed'
        and reporting_private.report_deliveries.suppression_reason in ('admin_designation_changed','email_changed','admin_inactive')
        then clock_timestamp() else reporting_private.report_deliveries.next_attempt_at end,
      authorization_id=coalesce(excluded.authorization_id,reporting_private.report_deliveries.authorization_id),
      updated_at=clock_timestamp();
    get diagnostics v_rows_changed = row_count;
    v_count := v_count + v_rows_changed;
  end loop;
$replacement$ || substring(v_def from v_end);
 v_def := replace(v_def, 'return v_count + v_rows_changed;', 'return v_count;');
 execute v_def;
 foreach v_def in array array[
  pg_get_functiondef('reporting_private.claim_next_delivery(integer)'::regprocedure)
 ] loop
  v_def := replace(v_def,'reporting_private.is_designated_admin(v_delivery.recipient_profile_id)','(v_role = ''admin'' and v_active is true and v_email = v_delivery.recipient_email_snapshot)');
  v_def := replace(v_def,'v_role = ''employee'' and (','v_role = ''employee'' and v_email = v_delivery.recipient_email_snapshot and (');
  if position('v_email = v_delivery.recipient_email_snapshot' in v_def)=0 then raise exception 'Claim recipient email snapshot check missing'; end if;
  execute v_def;
 end loop;

 -- Production's original reporting baseline has only claim_next_delivery.
 -- Derive a single-delivery variant from its now-hardened definition so
 -- targeted previews/tests can claim exactly one delivery without draining the queue.
 v_def := pg_get_functiondef('reporting_private.claim_next_delivery(integer)'::regprocedure);
 v_def := replace(
   v_def,
   'FUNCTION reporting_private.claim_next_delivery(p_lease_seconds integer)',
   'FUNCTION reporting_private.claim_delivery_by_id(p_delivery_id uuid, p_lease_seconds integer)'
 );
 v_def := replace(
   v_def,
   '  if p_lease_seconds is null or p_lease_seconds < 60 or p_lease_seconds > 1800 then',
   '  if p_delivery_id is null then raise exception ''A delivery ID is required'' using errcode = ''22023''; end if;' || chr(10) ||
   '  if p_lease_seconds is null or p_lease_seconds < 60 or p_lease_seconds > 1800 then'
 );
 v_def := replace(
   v_def,
   '     where d.delivery_status in (''pending'', ''retryable_failed'')',
   '     where d.delivery_id = p_delivery_id' || chr(10) ||
   '       and d.delivery_status in (''pending'', ''retryable_failed'')'
 );
 if position('FUNCTION reporting_private.claim_delivery_by_id(p_delivery_id uuid, p_lease_seconds integer)' in v_def)=0
    or position('where d.delivery_id = p_delivery_id' in v_def)=0
    or position('if p_delivery_id is null' in v_def)=0 then
   raise exception 'Could not derive targeted delivery claim function safely';
 end if;
 execute v_def;
 revoke all on function reporting_private.claim_delivery_by_id(uuid,integer) from public;
 grant execute on function reporting_private.claim_delivery_by_id(uuid,integer) to report_worker;

 v_def := pg_get_functiondef('reporting_private.validate_claimed_recipient(uuid,uuid)'::regprocedure);
 v_def := replace(v_def,'elsif reporting_private.is_designated_admin(v_delivery.recipient_profile_id) then','elsif v_role = ''admin'' and v_active is true and v_email = v_delivery.recipient_email_snapshot then');
 v_def := replace(v_def,'if v_role <> ''employee'' then','if v_role <> ''employee'' or v_email is distinct from v_delivery.recipient_email_snapshot then');
 if position('v_email = v_delivery.recipient_email_snapshot' in v_def)=0 then raise exception 'Final recipient email snapshot check missing'; end if;
 execute v_def;
end
$migration$;
