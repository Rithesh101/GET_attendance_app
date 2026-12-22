import { createClient } from 'npm:@supabase/supabase-js@2.57.0';
import { Pool } from 'jsr:@db/postgres@0.19.5';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from 'jsr:@simplewebauthn/server@14.1.0';
import { createAttendanceDatabaseUrl, withAttendanceExecutor } from './dbSecurity.js';

const allowedOrigins = new Set([
  Deno.env.get('APP_ORIGIN') ?? '',
  'https://fdb58296.get-attendance-app.pages.dev',
].filter(Boolean));
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json' };
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const url = Deno.env.get('SUPABASE_URL')!;
const anon = Deno.env.get('APP_ANON_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? (() => {
  try {
    const publishableKeys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}');
    return typeof publishableKeys.default === 'string' ? publishableKeys.default : '';
  } catch {
    return '';
  }
})();
const rpID = Deno.env.get('WEBAUTHN_RP_ID')!;
const origin = Deno.env.get('APP_ORIGIN')!;
const dbUrl = Deno.env.get('SUPABASE_DB_URL');
const dbUser = Deno.env.get('ATTENDANCE_DB_USER');
const dbPassword = Deno.env.get('ATTENDANCE_DB_PASSWORD');
let pool: Pool | null = null;
try {
  const restrictedUrl = createAttendanceDatabaseUrl({
    databaseUrl: dbUrl,
    databaseUser: dbUser,
    databasePassword: dbPassword,
    supabaseUrl: url,
  });
  pool = new Pool(restrictedUrl, 4, true);
} catch {
  let dbUrlDiagnostics: Record<string, unknown> = {};
  try {
    const parsedDbUrl = dbUrl ? new URL(dbUrl) : null;
    dbUrlDiagnostics = {
      dbUrlPresent: Boolean(dbUrl),
      dbUrlProtocolValid: Boolean(parsedDbUrl && ['postgres:', 'postgresql:'].includes(parsedDbUrl.protocol)),
      dbUrlPathValid: parsedDbUrl?.pathname === '/postgres',
      dbUrlHostPresent: Boolean(parsedDbUrl?.hostname),
      dbUrlPort: parsedDbUrl?.port || '5432',
      dbUrlSslMode: parsedDbUrl?.searchParams.get('sslmode') ?? 'unset',
      dbUrlHasHash: Boolean(parsedDbUrl?.hash),
      executorUserMatches: dbUser === 'attendance_executor',
      executorPasswordPresent: Boolean(dbPassword),
      supabaseUrlPresent: Boolean(url),
    };
  } catch {
    dbUrlDiagnostics = { dbUrlPresent: Boolean(dbUrl), dbUrlParseable: false };
  }
  console.error('Attendance database pool initialization rejected.', dbUrlDiagnostics);
  pool = null;
}
const rpc = async (name: string, p: Record<string, unknown>) => {
  if (!pool) return { data: null, error: new Error('Database operation failed') };
  try {
    return await withAttendanceExecutor(pool, async (connection) => {
      let result;
      switch (name) {
      case 'device_server_profile':
        result = await connection.queryObject`select public.device_server_profile(${p.p_user}::uuid) as result`;
        break;
      case 'device_server_issue_challenge':
        result = await connection.queryObject`select public.device_server_issue_challenge(${p.p_user}::uuid,${p.p_kind}::text,${p.p_action}::public.attendance_action) as result`;
        break;
      case 'device_server_registration_challenge':
        result = await connection.queryObject`select public.device_server_registration_challenge(${p.p_user}::uuid,${p.p_challenge_id}::uuid) as result`;
        break;
      case 'device_server_attendance_challenge':
        result = await connection.queryObject`select public.device_server_attendance_challenge(${p.p_user}::uuid,${p.p_challenge_id}::uuid) as result`;
        break;
      case 'device_server_credential':
        result = await connection.queryObject`select public.device_server_credential(${p.p_user}::uuid,${p.p_device_id}::uuid) as result`;
        break;
      case 'device_server_audit':
        result = await connection.queryObject`select public.device_server_audit(${p.p_user}::uuid,${p.p_event}::text,${p.p_detail}::text) as result`;
        break;
      case 'device_server_fail_challenge':
        result = await connection.queryObject`select public.device_server_fail_challenge(${p.p_user}::uuid,${p.p_challenge_id}::uuid,${p.p_reason}::text) as result`;
        break;
      case 'device_server_store_registration':
        result = await connection.queryObject`select public.device_server_store_registration(${p.p_user}::uuid,${p.p_challenge_id}::uuid,${JSON.stringify(p.p_credential)}::jsonb,${p.p_label}::text) as result`;
        break;
      case 'device_server_commit_attendance':
        result = await connection.queryObject`select public.device_server_commit_attendance(${p.p_user}::uuid,${p.p_challenge_id}::uuid,${p.p_action}::public.attendance_action,${p.p_lat}::double precision,${p.p_lng}::double precision,${p.p_accuracy}::double precision,${p.p_captured_at}::timestamptz,${p.p_new_counter}::bigint) as result`;
        break;
      default:
        throw new Error('Unsupported database operation.');
      }
      return { data: result.rows[0]?.result ?? null, error: null };
    });
  } catch (e) {
    const error = e as Record<string, unknown>;
    const readString = (key: string) => {
      try {
        const value = Reflect.get(e as object, key);
        return typeof value === 'string' ? value : '';
      } catch { return ''; }
    };
    const rawMessage = readString('message') || String(e);
    const safeMessage = rawMessage
      .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[database-url-redacted]')
      .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [redacted]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email-redacted]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, '[id-redacted]')
      .slice(0, 240);
    const code = readString('code');
    const nameValue = readString('name');
    const lower = safeMessage.toLowerCase();
    const safeCategory =
      lower.includes('attendance database identity check failed') ? 'executor_identity_mismatch' :
      lower.includes('password authentication failed') ? 'database_authentication_failed' :
      lower.includes('permission denied') ? 'database_permission_denied' :
      lower.includes('timeout') ? 'database_connection_timeout' :
      lower.includes('does not exist') || lower.includes('undefined function') ? 'database_object_missing' :
      lower.includes('connect') || lower.includes('connection') ? 'database_connection_failed' :
      'database_operation_failed';
    console.error('Attendance DB operation failed.', {
      operation: name,
      category: safeCategory,
      sqlState: code || 'unavailable',
      errorType: nameValue || 'Error',
      safeMessage,
      errorProperties: Object.getOwnPropertyNames(e as object).slice(0, 12),
    });
    return { data: null, error: new Error('Database operation failed') };
  }
};
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
const toB64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

// UX/policy guard only: User-Agent strings can be spoofed and are not device attestation.
const isSmartphoneUserAgent = (value: string) => /iPhone|iPod|Android.*Mobile|Mobile.*Android|Windows Phone/i.test(value);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    let originIsValid = false;
    try { originIsValid = Boolean(origin) && new URL(origin).origin === origin; } catch { originIsValid = false; }
    if (!rpID || !originIsValid || !anon || !pool) {
      console.error('Device security configuration check failed.', {
        hasRpId: Boolean(rpID),
        hasOrigin: Boolean(origin),
        originIsValid,
        hasApiKey: Boolean(anon),
        databasePoolConfigured: Boolean(pool),
      });
      return respond({
        error: 'Device security configuration is incomplete.',
        diagnostics: {
          rpIdConfigured: Boolean(rpID),
          appOriginConfigured: Boolean(origin),
          appOriginValid: originIsValid,
          apiKeyConfigured: Boolean(anon),
          databaseConfigurationAccepted: Boolean(pool),
        },
      }, 503);
    }
    const requestOrigin = req.headers.get('origin') ?? '';
    if (!allowedOrigins.has(requestOrigin)) return respond({ error: 'Request origin is not allowed.' }, 403);
    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return respond({ error: 'Please sign in again.' }, 401);
    const auth = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: userError } = await auth.auth.getUser(token);
    if (userError || !user) return respond({ error: 'Please sign in again.' }, 401);
    const { data: profile, error: profileError } = await rpc('device_server_profile', { p_user: user.id });
    if (profileError || !profile?.is_active) {
      console.error('Device security profile authorization failed.', {
        profileLookupReturnedData: Boolean(profile),
        profileIsActive: profile?.is_active === true,
        profileRole: typeof profile?.role === 'string' ? profile.role : 'missing',
        profileLookupFailed: Boolean(profileError),
        profileLookupErrorCode: typeof profileError?.code === 'string' ? profileError.code : 'none',
        authenticatedUserHasEmail: Boolean(user.email),
      });
      return respond({ error: 'An active employee profile is required.' }, 403);
    }
    const body = await req.json();
    const { operation } = body;

    if (operation === 'registration-options') {
      if (!isSmartphoneUserAgent(req.headers.get('user-agent') ?? '')) {
        return respond({ error: 'Device registration is limited to supported smartphones. Open Office Attendance on your personal iPhone or Android phone.' }, 403);
      }
      const { data: issued, error } = await rpc('device_server_issue_challenge', { p_user: user.id, p_kind: 'registration', p_action: null });
      if (error) throw error;
      if (issued?.rejected === 'rate_limited') throw new Error('Too many failed device checks. Wait 15 minutes or contact the administrator.');
      const options = await generateRegistrationOptions({
        rpName: 'Office Attendance', rpID, userID: new TextEncoder().encode(user.id),
        userName: profile.full_name || user.email || user.id, userDisplayName: profile.full_name || 'Employee',
        challenge: fromB64url(issued.challenge), timeout: 300000, attestationType: 'none',
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      });
      return respond({ challengeId: issued.id, options });
    }
    if (operation === 'registration-verify') {
      const { data: challengeRow, error } = await rpc('device_server_registration_challenge', { p_user: user.id, p_challenge_id: body.challengeId });
      if (error || !challengeRow) { await rpc('device_server_audit', { p_user: user.id, p_event: 'registration_failed', p_detail: 'Missing, expired, or replayed registration challenge' }); throw new Error('Registration challenge expired. Start again.'); }
      let verification;
      try { verification = await verifyRegistrationResponse({ response: body.response, expectedChallenge: challengeRow.challenge, expectedOrigin: requestOrigin, expectedRPID: rpID, requireUserVerification: true }); }
      catch { console.error('WebAuthn registration verification rejected.'); throw new Error('This smartphone could not complete secure device verification. Please try again or contact the administrator.'); }
      const info = verification.registrationInfo;
      const deviceType = info?.credentialDeviceType;
      const backupEligible = deviceType === 'multiDevice';
      const backedUp = info?.credentialBackedUp === true;
      if (!verification.verified || !info || !info.credential
        || !['singleDevice', 'multiDevice'].includes(deviceType)
        || (deviceType === 'singleDevice' && (backupEligible || backedUp))
        || (deviceType === 'multiDevice' && !backupEligible)
        || (backedUp && !backupEligible)) {
        await rpc('device_server_audit', { p_user: user.id, p_event: 'unsupported_authenticator', p_detail: 'Unsupported or inconsistent authenticator backup state' });
        return respond({ error: 'This authenticator could not be verified. Use a supported passkey on your smartphone and try again.' }, 422);
      }
      // These flags come from the verified WebAuthn registration result, never from the browser payload.
      const credential = {
        id: info.credential.id,
        publicKey: toB64url(info.credential.publicKey),
        counter: info.credential.counter,
        transports: body.response.response.transports || [],
        deviceType,
        backupEligible,
        backedUp
      };
      const { error: storeError } = await rpc('device_server_store_registration', { p_user: user.id, p_challenge_id: body.challengeId, p_credential: credential, p_label: String(body.label || 'Personal smartphone').slice(0,80) });
      if (storeError) throw storeError;
      return respond({ status: 'PENDING_APPROVAL' });
    }
    if (operation === 'attendance-options') {
      if (!['punch_in','punch_out'].includes(body.action)) return respond({ error: 'Invalid attendance action.' }, 400);
      const { data: issued, error } = await rpc('device_server_issue_challenge', { p_user: user.id, p_kind: 'attendance', p_action: body.action });
      if (error) throw error;
      if (issued?.rejected === 'rate_limited') throw new Error('Too many failed device checks. Wait 15 minutes or contact the administrator.');
      const options = await generateAuthenticationOptions({ rpID, challenge: fromB64url(issued.challenge), timeout: 120000, userVerification: 'required', allowCredentials: [{ id: issued.credential_id, transports: issued.transports }] });
      return respond({ challengeId: issued.id, options });
    }
    if (operation === 'attendance-verify') {
      if (!['punch_in','punch_out'].includes(body.action)) return respond({ error: 'Invalid attendance action.' }, 400);
      const { data: challenge, error: issueError } = await rpc('device_server_attendance_challenge', { p_user: user.id, p_challenge_id: body.challengeId });
      if (issueError || !challenge || challenge.action !== body.action || challenge.consumed_at || Date.parse(challenge.expires_at) <= Date.now()) {
        if (body.challengeId) await rpc('device_server_fail_challenge', { p_user: user.id, p_challenge_id: body.challengeId, p_reason: 'missing, expired, replayed, or action-mismatched challenge' });
        throw new Error('Attendance verification expired. Please try again.');
      }
      const { data: credential, error: credentialError } = await rpc('device_server_credential', { p_user: user.id, p_device_id: challenge.device_id });
      if (credentialError || !credential || credential.status !== 'ACTIVE') throw new Error('Your approved device is no longer active. Contact the administrator.');
      let verification;
      try { verification = await verifyAuthenticationResponse({ response: body.response, expectedChallenge: challenge.challenge, expectedOrigin: requestOrigin, expectedRPID: rpID, requireUserVerification: true, credential: { id: credential.credential_id, publicKey: fromB64url(credential.public_key), counter: credential.counter, transports: credential.transports } }); }
      catch { console.error('WebAuthn assertion verification rejected.'); await rpc('device_server_fail_challenge', { p_user: user.id, p_challenge_id: body.challengeId, p_reason: 'assertion verification failed' }); throw new Error('Device verification failed. No attendance was recorded.'); }
      if (!verification.verified || !verification.authenticationInfo.userVerified) { await rpc('device_server_fail_challenge', { p_user: user.id, p_challenge_id: body.challengeId, p_reason: 'user verification missing' }); throw new Error('Device verification failed. No attendance was recorded.'); }
      const p = body.position || {};
      const { data, error } = await rpc('device_server_commit_attendance', { p_user: user.id, p_challenge_id: body.challengeId, p_action: body.action, p_lat: p.lat, p_lng: p.lng, p_accuracy: p.accuracy, p_captured_at: p.capturedAt, p_new_counter: verification.authenticationInfo.newCounter });
      if (error) throw error;
      return respond(data);
    }
    return respond({ error: 'Unknown device security operation.' }, 400);
  } catch (e) {
    console.error('Device security request failed.');
    return respond({ error: e instanceof Error ? e.message : 'Device security request failed.' }, 400);
  }
});
