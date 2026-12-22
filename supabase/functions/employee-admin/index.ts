import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import nodemailer from 'npm:nodemailer@6.9.16';
import { Pool } from 'jsr:@db/postgres@0.19.5';

const origin = Deno.env.get('APP_ORIGIN') ?? '';
const cors = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json' },
});
const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[character] || character);
const appUrl = (path: string) => new URL(path, origin).toString();
const notificationSubjects: Record<string, string> = {
  employee_invited: 'Employee invitation created',
  invitation_accepted: 'Employee invitation accepted',
  device_enrollment_pending: 'Device enrollment awaiting approval',
  device_approved: 'Employee device approved',
  device_rejected: 'Employee device enrollment rejected',
  device_revoked: 'Employee device revoked',
  employee_deactivated: 'Employee account deactivated',
  employee_reactivated: 'Employee account reactivated',
  role_changed: 'Administrator role changed',
};
type ProfileOperation = 'actor' | 'directory' | 'target' | 'email_lookup' | 'reconcile_invitation' | 'accept_invitation' | 'update_admin_profile' | 'admin_recipients' | 'delete_eligibility';
const dbUrl = Deno.env.get('SUPABASE_DB_URL');
const dbUser = Deno.env.get('EMPLOYEE_ADMIN_DB_USER');
const dbPassword = Deno.env.get('EMPLOYEE_ADMIN_DB_PASSWORD');
const dbApiUrl = Deno.env.get('SUPABASE_URL');
// A maximum of three live or pending database leases per Edge isolate.
// Aggregate connection demand therefore scales with the isolate count.
const profilePoolSize = 3;
const profileAcquireTimeoutMs = 4_000;
const profileQueueTimeoutMs = 2_000;
let profilePool: Pool | null = null;
let activeProfileLeases = 0;
const profileLeaseWaiters: Array<{ resolve: (release: () => void) => void; reject: (error: Error) => void; timer: number }> = [];
function makeProfileRelease() {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const waiter = profileLeaseWaiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(makeProfileRelease());
    } else {
      activeProfileLeases = Math.max(0, activeProfileLeases - 1);
    }
  };
}
async function acquireProfileLease() {
  if (activeProfileLeases < profilePoolSize) {
    activeProfileLeases++;
    return makeProfileRelease();
  }
  return await new Promise<() => void>((resolve, reject) => {
    const waiter = {
      resolve,
      reject,
      timer: setTimeout(() => {
        const index = profileLeaseWaiters.indexOf(waiter);
        if (index >= 0) profileLeaseWaiters.splice(index, 1);
        reject(new Error('Profile database busy'));
      }, profileQueueTimeoutMs),
    };
    profileLeaseWaiters.push(waiter);
  });
}
function createProfilePool() {
  if (!dbUrl || dbUser !== 'employee_admin_executor' || !dbPassword || !dbApiUrl) return null;
  try {
    const url = new URL(dbUrl);
    const apiUrl = new URL(dbApiUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname !== '/postgres' || url.hash) return null;
    if (apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) return null;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const localHosts = new Set(['localhost', '127.0.0.1', '::1', 'db']);
    const isLocal = localHosts.has(host);
    const port = Number(url.port || '5432');
    if (!Number.isInteger(port) || (isLocal ? ![5432, 54322].includes(port) : port !== 5432)) return null;
    if (isLocal) {
      if (!['http:', 'https:'].includes(apiUrl.protocol) || !['localhost', '127.0.0.1', '[::1]', 'kong', 'supabase_kong_office-attendance-pwa'].includes(apiUrl.hostname.toLowerCase())) return null;
    } else {
      if (apiUrl.protocol !== 'https:' || !apiUrl.hostname.endsWith('.supabase.co')) return null;
      const expectedDbHost = `db.${apiUrl.hostname.toLowerCase()}`;
      if (host !== expectedDbHost) return null;
    }
    // @db/postgres 0.19.5 supports server startup options, not client-side
    // query cancellation. These server limits bound SQL and lock waits.
    url.search = '';
    url.searchParams.set('sslmode', isLocal ? 'disable' : 'verify-full');
    url.searchParams.set('options', '-c statement_timeout=8000 -c lock_timeout=3000');
    url.username = dbUser;
    url.password = dbPassword;
    return new Pool(url.href, profilePoolSize, true);
  } catch {
    return null;
  }
}
profilePool = createProfilePool();
async function profileApi(operation: ProfileOperation, actorId: string, values: Record<string, unknown> = {}) {
  if (!profilePool) return { data: null, error: new Error('Profile operation unavailable') };
  let releaseLease: (() => void) | undefined;
  let connection;
  let leaseTransferred = false;
  try {
    releaseLease = await acquireProfileLease();
    const pendingConnection = profilePool.connect();
    let timeout: number | undefined;
    try {
      connection = await Promise.race([
        pendingConnection,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Profile database acquisition timed out')), profileAcquireTimeoutMs);
        }),
      ]);
    } catch {
      // The driver has no connect cancellation API. Keep the lease until a
      // late connection resolves, then return it safely to the pool.
      leaseTransferred = true;
      void pendingConnection.then((lateConnection) => {
        lateConnection.release();
        releaseLease?.();
        releaseLease = undefined;
      }, () => {
        releaseLease?.();
        releaseLease = undefined;
      });
      throw new Error('Profile database acquisition failed');
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
    const result = operation === 'delete_eligibility'
      ? await connection.queryObject`select public.employee_admin_delete_eligibility(${actorId}::uuid,${(values.targetId ?? null) as string | null}::uuid) as result`
      : await connection.queryObject`select public.employee_admin_profile_api(
          ${operation}::text,${actorId}::uuid,${(values.targetId ?? null) as string | null}::uuid,
          ${(values.email ?? null) as string | null}::text,${(values.fullName ?? null) as string | null}::text,
          ${(values.department ?? null) as string | null}::text,${(values.invitationId ?? null) as string | null}::uuid) as result`;
    return { data: result.rows[0]?.result ?? null, error: null };
  } catch {
    return { data: null, error: new Error('Profile operation failed') };
  } finally {
    connection?.release();
    if (!leaseTransferred) releaseLease?.();
  }
}
async function sendInvitationEmail(email: string, fullName: string, actionLink: string) {
  const host = Deno.env.get('ATTENDANCE_SMTP_HOST');
  const user = Deno.env.get('ATTENDANCE_SMTP_USER');
  const password = Deno.env.get('ATTENDANCE_SMTP_PASSWORD');
  const from = Deno.env.get('ATTENDANCE_SMTP_FROM');
  const port = Number(Deno.env.get('ATTENDANCE_SMTP_PORT') || '587');
  if (!host || !user || !password || !from || !actionLink) return false;
  const transporter = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user, pass: password },
  });
  try {
    await transporter.sendMail({
      from, to: email, subject: 'Your Office Attendance invitation',
      text: `Hello ${fullName},\n\nYour Office Attendance account is ready for setup. Verify your company email and create your password using this secure link:\n\n${actionLink}\n\nIf you were not expecting this invitation, contact your administrator.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172033"><h2>Welcome to Office Attendance</h2><p>Hello ${escapeHtml(fullName)},</p><p>Your account is ready for setup. Verify your company email and create your password to activate your attendance account.</p><p><a href="${escapeHtml(actionLink)}" style="display:inline-block;padding:12px 18px;background:#087f5b;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Accept invitation</a></p><p style="font-size:12px;color:#68748a">If the button does not work, copy this link into your browser:<br/>${escapeHtml(actionLink)}</p><p style="font-size:12px;color:#68748a">If you were not expecting this invitation, contact your administrator.</p></div>`,
    });
    return true;
  } catch {
    return false;
  } finally {
    transporter.close();
  }
}

async function sendAdminNotification(admin: ReturnType<typeof createClient>, actorId: string, eventType: string, employeeName: string, additionalRecipients: string[] = []) {
  const host = Deno.env.get('ATTENDANCE_SMTP_HOST');
  const user = Deno.env.get('ATTENDANCE_SMTP_USER');
  const password = Deno.env.get('ATTENDANCE_SMTP_PASSWORD');
  const from = Deno.env.get('ATTENDANCE_SMTP_FROM');
  const port = Number(Deno.env.get('ATTENDANCE_SMTP_PORT') || '587');
  if (!host || !user || !password || !from || !notificationSubjects[eventType]) return false;
  const { data: admins, error } = await profileApi('admin_recipients', actorId);
  if (error || !Array.isArray(admins) || !admins.length) return false;
  const recipients = [...new Set([...admins, ...additionalRecipients].filter((email) => typeof email === 'string' && email))];
  const transporter = nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: port !== 465, auth: { user, pass: password } });
  try {
    await transporter.sendMail({
      from, to: recipients.join(','),
      subject: notificationSubjects[eventType],
      text: `${notificationSubjects[eventType]}\n\nEmployee: ${employeeName}\n\nOpen the Office Attendance administrator portal to review. No attendance location or GPS information is included.`,
    });
    return true;
  } catch {
    return false;
  } finally {
    transporter.close();
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST' || !origin || new URL(origin).origin !== origin) return response({ error: 'Invalid application configuration.' }, 503);
    if (req.headers.get('origin') !== origin) return response({ error: 'Request origin is not allowed.' }, 403);
    const url = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('APP_ANON_KEY');
    const serviceKey = Deno.env.get('APP_SERVICE_ROLE_KEY');
    if (!url || !anonKey || !serviceKey || !profilePool) return response({ error: 'Employee administration is not configured.' }, 503);
    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return response({ error: 'Sign in again to continue.' }, 401);
    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser(token);
    if (authError || !user) return response({ error: 'Sign in again to continue.' }, 401);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    const { data: actor, error: profileError } = await profileApi('actor', user.id);
    const input = await req.json();
    const action = input?.action;
    // Invitation acceptance is the one operation that creates/reactivates the
    // employee profile. Its SQL path verifies ownership and Auth confirmation.
    if ((profileError || !actor?.is_active) && action !== 'accept') return response({ error: 'An active employee profile is required.' }, 403);

    if (action === 'set-active') {
      const targetId = typeof input.employee_id === 'string' ? input.employee_id : '';
      const active = input.active;
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      const replacementId = typeof input.replacement_admin_id === 'string' ? input.replacement_admin_id : null;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)
        || typeof active !== 'boolean' || !reason || reason.length > 500) {
        return response({ error: 'Check the employee status change details.' }, 400);
      }
      const { error: changeError } = await userClient.rpc('admin_set_employee_active', {
        p_target_profile_id: targetId, p_active: active, p_reason: reason, p_replacement_admin_id: replacementId,
      });
      if (changeError) return response({ error: 'Employee status could not be changed.' }, 409);
      // The database/RLS status remains the primary access control. Auth ban/unban
      // is an additional session revocation defense handled only server-side.
      const { error: authStateError } = await admin.auth.admin.updateUserById(targetId, {
        ban_duration: active ? 'none' : '876000h',
      });
      return response({ success: true, session_revoked: !authStateError, auth_state_warning: !!authStateError });
    }

    if (action === 'sync-email') {
      if (!user.email || !user.email_confirmed_at) return response({ error: 'Confirm the new address through Supabase Auth first.' }, 403);
      const { error } = await admin.rpc('sync_verified_profile_email', { p_profile_id: user.id, p_verified_email: user.email });
      if (error) return response({ error: 'The verified email could not be synchronized. Contact an administrator.' }, 409);
      return response({ success: true });
    }

    if (action === 'notify-admins') {
      const eventType = typeof input.event_type === 'string' ? input.event_type : '';
      const targetId = typeof input.employee_id === 'string' ? input.employee_id : user.id;
      if (!notificationSubjects[eventType]) return response({ error: 'Unsupported notification event.' }, 400);
      const { data: target, error: targetError } = await profileApi('target', user.id, { targetId });
      if (targetError || !target) return response({ error: 'Employee not found.' }, 404);
      if (actor.role !== 'admin' && !(eventType === 'device_enrollment_pending' && targetId === user.id)) {
        return response({ error: 'Administrator access required.' }, 403);
      }
      if (eventType === 'device_enrollment_pending') {
        const { data: devices, error } = await userClient.rpc('device_security_status');
        if (error || !devices?.some((device: { status: string }) => device.status === 'PENDING_APPROVAL')) return response({ error: 'No pending device enrollment exists.' }, 409);
      } else if (eventType.startsWith('device_')) {
        const { data: devices, error } = await userClient.rpc('device_security_status');
        const expected = eventType === 'device_approved' ? 'ACTIVE' : eventType === 'device_rejected' ? 'REJECTED' : 'REVOKED';
        if (error || !devices?.some((device: { employee_id?: string; status: string }) => device.employee_id === targetId && device.status === expected)) return response({ error: 'The matching device state could not be verified.' }, 409);
      } else {
        const expected = eventType === 'employee_deactivated' ? 'employee_deactivated'
          : eventType === 'employee_reactivated' ? 'employee_reactivated'
          : eventType === 'role_changed' ? 'role_promoted,role_demoted' : '';
        const allowedTypes = expected.split(',');
        const { data: recentEvents, error } = await admin.from('employee_admin_audit').select('audit_id')
          .eq('actor_profile_id', user.id).eq('target_profile_id', targetId).in('event_type', allowedTypes)
          .gte('created_at', new Date(Date.now() - 5 * 60_000).toISOString()).limit(1);
        if (error || !recentEvents?.length) return response({ error: 'No matching recent administrator action was found.' }, 409);
      }
      const delivered = await sendAdminNotification(admin, user.id, eventType, target.full_name,
        ['employee_deactivated','employee_reactivated','role_changed','device_approved','device_rejected','device_revoked'].includes(eventType) ? [target.email] : []);
      await admin.from('employee_admin_audit').insert({ actor_profile_id: user.id, target_profile_id: targetId,
        event_type: delivered ? 'notification_sent' : 'notification_not_configured_or_failed', event_data: { notification_type: eventType } });
      return response({ success: true, notified: delivered });
    }

    if (action === 'accept') {
      const invitationId = user.user_metadata?.invitation_id;
      const email = user.email?.trim().toLowerCase();
      const { data: invite, error } = await admin.from('employee_invitations').select('*').eq('id', invitationId).maybeSingle();
      if (error || !invite || invite.auth_user_id !== user.id || invite.email !== email || invite.invitation_status !== 'pending') {
        return response({ error: 'This invitation is invalid or already used. Ask an administrator for help.' }, 403);
      }
      if (!user.email_confirmed_at) return response({ error: 'Verify your company email before accepting the invitation.' }, 403);
      if (!invite.expires_at || Date.parse(invite.expires_at) <= Date.now()) {
        await admin.from('employee_invitations').update({ invitation_status: 'expired', updated_at: new Date().toISOString() }).eq('id', invite.id);
        return response({ error: 'This invitation has expired. Ask an administrator to resend it.' }, 410);
      }
      const fullName = typeof input.full_name === 'string' ? input.full_name.trim() : invite.full_name;
      const department = typeof input.department === 'string' ? input.department.trim() : invite.department;
      if (!fullName || fullName.length > 120 || department.length > 120) return response({ error: 'Check your profile details.' }, 400);
      const { error: acceptanceError } = await profileApi('accept_invitation', user.id,
        { targetId: user.id, invitationId: invite.id, fullName, department });
      if (acceptanceError) return response({ error: 'Your invitation could not be accepted. Ask an administrator to reconcile it.' }, 409);
      // Remove the onboarding marker after the profile is activated so a
      // subsequent app load cannot route this employee back into onboarding.
      const cleanedMetadata = { ...(user.user_metadata || {}) };
      delete cleanedMetadata.invitation_id;
      await admin.auth.admin.updateUserById(user.id, { user_metadata: cleanedMetadata });
      const notified = await sendAdminNotification(admin, user.id, 'invitation_accepted', fullName);
      await admin.from('employee_admin_audit').insert({ actor_profile_id: user.id, target_profile_id: user.id, invitation_id: invite.id,
        event_type: notified ? 'notification_sent' : 'notification_not_configured_or_failed', event_data: { notification_type: 'invitation_accepted' } });
      return response({ success: true });
    }

    if (actor.role !== 'admin' || actor.is_active !== true) return response({ error: 'Administrator access required.' }, 403);
    if (action === 'list') {
      const [peopleResult, invitationsResult, devicesResult] = await Promise.all([
        profileApi('directory', user.id),
        admin.from('employee_invitations').select('id,email,full_name,department,auth_user_id,invitation_status,invited_by,created_at,last_sent_at,expires_at,accepted_at').order('created_at', { ascending: false }),
        userClient.rpc('device_security_status'),
      ]);
      if (peopleResult.error || invitationsResult.error || devicesResult.error) return response({ error: 'Employee records could not be loaded.' }, 500);
      return response({ employees: peopleResult.data ?? [], invitations: invitationsResult.data ?? [], devices: devicesResult.data ?? [] });
    }

    if (action === 'invite' || action === 'resend') {
      const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
      const fullName = typeof input.full_name === 'string' ? input.full_name.trim() : '';
      const department = typeof input.department === 'string' ? input.department.trim() : '';
      if (!validEmail(email) || fullName.length < 1 || fullName.length > 120 || department.length > 120) {
        return response({ error: 'Enter a valid company email, name, and department.' }, 400);
      }

      let { data: invite, error: inviteLookupError } = await admin.from('employee_invitations').select('*').eq('email', email).maybeSingle();
      if (inviteLookupError) return response({ error: 'Invitation status could not be checked.' }, 500);
      const { data: existingProfile, error: profileLookupError } = await profileApi('email_lookup', user.id, { email });
      if (profileLookupError) return response({ error: 'Employee profile status could not be checked.' }, 500);
      if (existingProfile && (!invite || existingProfile.id !== invite.auth_user_id)) {
        return response({ error: 'An account already uses that company email. Contact an administrator to reconcile it.' }, 409);
      }

      if (invite?.invitation_status === 'accepted') return response({ error: 'This invitation has already been accepted.' }, 409);
      if (action === 'resend' && !invite) return response({ error: 'No invitation exists for that email.' }, 404);
      if (invite?.auth_user_id && invite.last_sent_at && Date.now() - Date.parse(invite.last_sent_at) < 60_000) {
        return response({ error: 'Please wait one minute before resending this invitation.' }, 429);
      }
      if (!invite) {
        const { data, error } = await admin.from('employee_invitations').insert({
          email, full_name: fullName, department, invited_by: user.id, invitation_status: 'inviting',
        }).select('*').single();
        if (error) return response({ error: 'An invitation request for this email already exists or could not be created.' }, 409);
        invite = data;
      } else if (action === 'invite' && invite.invitation_status === 'pending' && !invite.auth_user_id) {
        return response({ error: 'This invitation is still being reconciled. Refresh the directory and retry shortly.' }, 409);
      } else if (action === 'invite' && invite.invitation_status === 'failed') {
        const { error } = await admin.from('employee_invitations').update({
          invitation_status: 'inviting', full_name: fullName, department, updated_at: new Date().toISOString(),
        }).eq('id', invite.id);
        if (error) return response({ error: 'The previous invitation could not be reconciled.' }, 500);
        invite = { ...invite, invitation_status: 'inviting', full_name: fullName, department };
      }

      let authUserId = invite.auth_user_id as string | null;
      const resendExistingInvitation = action === 'resend' || (action === 'invite' && invite?.invitation_status === 'pending' && !!authUserId);
      if (resendExistingInvitation && authUserId) {
        const { data: authUserResult, error: getUserError } = await admin.auth.admin.getUserById(authUserId);
        if (getUserError || !authUserResult.user || authUserResult.user.email?.toLowerCase() !== email) {
          return response({ error: 'The existing invitation account could not be verified. Reconcile the account before resending.' }, 409);
        }
        // A confirmed-but-unaccepted account must use a fresh magic link:
        // Supabase will not issue another invite link to an already-confirmed user.
        // Unconfirmed accounts receive an invite link, with magic-link fallback.
        const linkOptions = {
          redirectTo: appUrl('/welcome'),
          data: { invitation_id: invite.id, full_name: fullName },
        };
        let generated;
        let linkError;
        if (authUserResult.user.email_confirmed_at) {
          const fresh = await admin.auth.admin.generateLink({
            type: 'magiclink', email, options: linkOptions,
          });
          generated = fresh.data;
          linkError = fresh.error;
        } else {
          const fresh = await admin.auth.admin.generateLink({
            type: 'invite', email, options: linkOptions,
          });
          generated = fresh.data;
          linkError = fresh.error;
          if (linkError || !generated?.properties?.action_link) {
            const fallback = await admin.auth.admin.generateLink({
              type: 'magiclink', email, options: linkOptions,
            });
            generated = fallback.data;
            linkError = fallback.error;
          }
        }
        const hashedToken = generated?.properties?.hashed_token;
        const linkType = authUserResult.user.email_confirmed_at ? 'magiclink' : 'invite';
        if (linkError || !hashedToken) return response({ error: 'A fresh invitation token could not be generated. Please retry or reconcile this invitation.' }, 502);
        const actionLink = new URL('/welcome', origin);
        actionLink.searchParams.set('invite_token', hashedToken);
        actionLink.searchParams.set('invite_type', linkType);
        const delivered = await sendInvitationEmail(email, fullName, actionLink.toString());
        if (!delivered) return response({ error: 'The invitation link was generated but email delivery failed. Check the attendance SMTP configuration.' }, 503);
      } else if (!authUserId) {
        const { data: users, error: usersError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (usersError) return response({ error: 'Invitation reconciliation is temporarily unavailable.' }, 503);
        const taggedUser = users.users.find((candidate) => candidate.email?.toLowerCase() === email
          && candidate.user_metadata?.invitation_id === invite.id && candidate.invited_at && !candidate.email_confirmed_at);
        if (taggedUser) authUserId = taggedUser.id;
        else {
          const fresh = await admin.auth.admin.generateLink({
            type: 'invite', email,
            options: { redirectTo: appUrl('/welcome'), data: { invitation_id: invite.id, full_name: fullName } },
          });
          const hashedToken = fresh.data?.properties?.hashed_token;
          const invitedUser = fresh.data?.user;
          if (fresh.error || !hashedToken || !invitedUser) {
            await admin.from('employee_invitations').update({ invitation_status: 'failed', updated_at: new Date().toISOString() }).eq('id', invite.id);
            await admin.from('employee_admin_audit').insert({ actor_profile_id: user.id, invitation_id: invite.id, event_type: 'invitation_failed', reason: 'Auth invitation token could not be generated' });
            return response({ error: 'The invitation could not be generated. Retry from the directory or reconcile the existing Auth account.' }, 502);
          }
          authUserId = invitedUser.id;
          const actionLink = new URL('/welcome', origin);
          actionLink.searchParams.set('invite_token', hashedToken);
          actionLink.searchParams.set('invite_type', 'invite');
          const delivered = await sendInvitationEmail(email, fullName, actionLink.toString());
          if (!delivered) return response({ error: 'The invitation token was generated but email delivery failed. Check the attendance SMTP configuration.' }, 503);
        }
        const { error: linkError } = await admin.from('employee_invitations').update({
          auth_user_id: authUserId, invitation_status: 'inviting', updated_at: new Date().toISOString(),
        }).eq('id', invite.id);
        if (linkError) return response({ error: 'Auth invitation exists; retry reconciliation before sending another invite.' }, 500);
      }

      const { data: profileById, error: idLookupError } = await profileApi('reconcile_invitation', user.id,
        { targetId: authUserId, invitationId: invite.id });
      if (idLookupError) return response({ error: 'Auth invitation exists; profile reconciliation is required. Retry this invitation.' }, 500);
      if (profileById && (profileById.email.toLowerCase() !== email || profileById.role !== 'employee')) {
        return response({ error: 'The Auth account conflicts with an existing profile. Contact the designated administrator.' }, 409);
      }
      const now = new Date();
      const expires = new Date(now.getTime() + 60 * 60 * 1000);
      const { error: stateError } = await admin.from('employee_invitations').update({
        auth_user_id: authUserId, invitation_status: 'pending', last_sent_at: now.toISOString(), expires_at: expires.toISOString(), updated_at: now.toISOString(),
      }).eq('id', invite.id);
      if (stateError) return response({ error: 'Invitation was sent but status reconciliation is required.' }, 500);
      await admin.from('employee_admin_audit').insert({
        actor_profile_id: user.id, target_profile_id: authUserId, invitation_id: invite.id,
        event_type: resendExistingInvitation ? 'invitation_resent' : 'invitation_created',
      });
      const notified = await sendAdminNotification(admin,user.id,'employee_invited',invite.full_name as string);
      await admin.from('employee_admin_audit').insert({ actor_profile_id:user.id,target_profile_id:authUserId,invitation_id:invite.id,
        event_type:notified?'notification_sent':'notification_not_configured_or_failed',event_data:{notification_type:'employee_invited'} });
      return response({ success: true, notified, message: resendExistingInvitation ? 'Invitation resent.' : 'Invitation sent.' });
    }

    if (action === 'delete') {
      const targetId = typeof input.employee_id === 'string' ? input.employee_id : '';
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId)
        || targetId === user.id || !reason || reason.length > 500) {
        return response({ error: 'Choose a different employee account and provide a reason.' }, 400);
      }
      const [{ data: target, error: targetError }, { data: eligibility, error: eligibilityError }] = await Promise.all([
        profileApi('target', user.id, { targetId }),
        profileApi('delete_eligibility', user.id, { targetId }),
      ]);
      if (targetError || !target) return response({ error: 'Employee account was not found.' }, 404);
      if (eligibilityError || !eligibility || eligibility.profile_exists !== true) {
        return response({ error: 'Attendance history could not be checked. The account was not deleted.' }, 503);
      }
      if (eligibility.can_delete_without_history !== true) {
        return response({ error: 'This employee has attendance or leave history. Permanently deleting the account is blocked to preserve those records. Deactivate the account instead.' }, 409);
      }
      const { data: designatedId, error: designatedError } = await userClient.rpc('get_designated_admin_profile_id');
      if (designatedError) return response({ error: 'Administrator protection could not be verified. The account was not deleted.' }, 503);
      if (targetId === designatedId || target.role === 'admin') {
        return response({ error: 'Administrator accounts cannot be deleted here. Transfer administrator responsibility and change the account role first.' }, 409);
      }
      await admin.from('employee_admin_audit').insert({
        actor_profile_id: user.id, target_profile_id: targetId, event_type: 'employee_deleted',
        reason, event_data: { email: target.email, full_name: target.full_name },
      });
      const { error: deleteError } = await admin.auth.admin.deleteUser(targetId);
      if (deleteError) return response({ error: 'The employee Auth account could not be deleted. No account removal was completed.' }, 409);
      return response({ success: true, message: 'Employee account deleted. Attendance history was not present and no historical records were removed.' });
    }

    if (action === 'update-profile') {
      const targetId = typeof input.employee_id === 'string' ? input.employee_id : '';
      const fullName = typeof input.full_name === 'string' ? input.full_name.trim() : '';
      const department = typeof input.department === 'string' ? input.department.trim() : '';
      if (!targetId || !fullName || fullName.length > 120 || department.length > 120) return response({ error: 'Check the employee profile fields.' }, 400);
      const { error } = await profileApi('update_admin_profile', user.id, { targetId, fullName, department });
      if (error) return response({ error: 'Employee profile could not be updated.' }, 500);
      return response({ success: true });
    }

    return response({ error: 'Unsupported employee administration action.' }, 400);
  } catch {
    return response({ error: 'Employee administration request failed.' }, 500);
  }
});
