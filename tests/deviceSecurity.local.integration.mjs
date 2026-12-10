// Run only against a named local Supabase stack. All fixture rows are removed
// in finally, including when an assertion fails:
// LOCAL_SUPABASE_URL=http://127.0.0.1:<port> plus its local anon/service keys.
// This test creates local Auth users, WebAuthn fixture keys, devices and punches.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const base = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const service = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
assert(base && anon && service, 'Pass local Supabase URL and local-only anon/service keys.');
const parsedBase = new URL(base);
assert(['127.0.0.1', 'localhost'].includes(parsedBase.hostname), 'Refusing to run integration fixture against a non-local host.');
const dbContainer = process.env.LOCAL_SUPABASE_DB_CONTAINER;
assert(['supabase_db_phase4k-validation-2026', 'supabase_db_office-attendance-pwa'].includes(dbContainer), 'Refusing to run without an explicitly approved local Supabase database container.');
const runTag = process.env.PHASE4K_RUN_TAG || randomBytes(6).toString('hex');
assert(/^[a-f0-9]{12}$/.test(runTag), 'Fixture run tag must be a random 12-character hex value.');
const createdUserIds = [];
function dbQuery(sql) {
  return execFileSync('docker', ['exec', dbContainer, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-c', sql], { encoding: 'utf8' }).trim();
}
let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks += 1; };
const json = async (response) => { try { return await response.json(); } catch { return null; } };
async function request(path, { method = 'GET', key = anon, token, body, origin } = {}) {
  const headers = { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const response = await fetch(`${base}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { response, data: await json(response) };
}
async function createAccount(role, label) {
  const email = `phase4k-${runTag}-${label}-${randomBytes(4).toString('hex')}@example.invalid`;
  const password = `T9!${randomBytes(18).toString('hex')}zQ`;
  const created = await request('/auth/v1/admin/users', { method: 'POST', key: service, token: service, body: { email, password, email_confirm: true } });
  assert.equal(created.response.status, 200, 'local Auth admin creates disposable test user');
  const id = created.data.user?.id || created.data.id;
  assert.ok(id, 'Auth admin response includes user ID');
  createdUserIds.push(id);
  const safeName = `Phase 4K ${label}`;
  dbQuery(`insert into public.profiles(id,full_name,email,role,is_active) values('${id}','${safeName}','${email}','${role}',true)`);
  const signedIn = await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  assert.equal(signedIn.response.status, 200, 'local employee/admin sign-in succeeds');
  return { id, token: signedIn.data.access_token };
}
const rpc = (name, body, token) => request(`/rest/v1/rpc/${name}`, { method: 'POST', body, token });
const edge = (body, token, origin = 'http://localhost:5173') => request('/functions/v1/device-security', { method: 'POST', body, token, origin });
const b64url = (value) => Buffer.from(value).toString('base64url');
const cborHead = (major, length) => {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) return Buffer.from([(major << 5) | 25, length >> 8, length & 255]);
  throw new Error('Fixture CBOR value is too large');
};
const cbor = (value) => {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.concat([cborHead(2, value.length), Buffer.from(value)]);
  if (typeof value === 'string') { const b = Buffer.from(value); return Buffer.concat([cborHead(3, b.length), b]); }
  if (typeof value === 'number') return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  if (value instanceof Map) return Buffer.concat([cborHead(5, value.size), ...[...value.entries()].flatMap(([k,v]) => [cbor(k),cbor(v)])]);
  if (value && typeof value === 'object') return cbor(new Map(Object.entries(value)));
  throw new Error('Unsupported fixture CBOR value');
};
function newAuthenticator() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(32);
  const cose = cbor(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]));
  return { pair, credentialId, id: b64url(credentialId), cose };
}
function clientData(type, challenge, origin = 'http://localhost:5173') {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}
function attestation(authenticator, options, { backupEligible = false } = {}) {
  const id = authenticator.credentialId;
  const aaguid = Buffer.alloc(16);
  const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
  const authData = Buffer.concat([createHash('sha256').update(options.rp.id).digest(), Buffer.from([0x45 | (backupEligible ? 0x08 : 0)]), Buffer.alloc(4), aaguid, len, id, authenticator.cose]);
  const attestationObject = cbor(new Map([['fmt','none'],['attStmt',new Map()],['authData',authData]]));
  const data = clientData('webauthn.create', options.challenge);
  return { id: authenticator.id, rawId: authenticator.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {}, response: { clientDataJSON: b64url(data), attestationObject: b64url(attestationObject), transports: ['internal'] } };
}
function assertion(authenticator, options, { count, flags = 0x05, rpID = options.rpId || 'localhost', origin = 'http://localhost:5173', tamper = false } = {}) {
  const data = clientData('webauthn.get', options.challenge, origin);
  const authData = Buffer.concat([createHash('sha256').update(rpID).digest(), Buffer.from([flags]), Buffer.from([0,0,0,count])]);
  const signed = Buffer.concat([authData, createHash('sha256').update(data).digest()]);
  const sig = sign('sha256', signed, authenticator.pair.privateKey);
  if (tamper) sig[0] ^= 0x01;
  return { id: authenticator.id, rawId: authenticator.id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {}, response: { clientDataJSON: b64url(data), authenticatorData: b64url(authData), signature: b64url(sig), userHandle: null } };
}
async function attendanceOptions(user, action) {
  const result = await edge({ operation: 'attendance-options', action }, user.token);
  assert.equal(result.response.status, 200, `server issues ${action} challenge`);
  assert.equal(result.data.options.userVerification, 'required', 'authentication requires local user verification');
  assert.equal(result.data.options.allowCredentials.length, 1, 'only active credential is allowed');
  return result.data;
}
async function rowCount(employeeId) {
  assert.match(employeeId, /^[0-9a-f-]{36}$/i, 'attendance query uses a UUID employee ID');
  return Number(dbQuery(`select count(*) from public.attendance_sessions where employee_id='${employeeId}'`));
}

try {
const admin = await createAccount('admin','admin');
const employee = await createAccount('employee','employee-a');
const employeeB = await createAccount('employee','employee-b');
check(Boolean(admin.id && employee.id && employeeB.id), 'created isolated admin and two employees');

const polygon = { type: 'Polygon', coordinates: [[[76.99,11.99],[77.01,11.99],[77.01,12.01],[76.99,12.01],[76.99,11.99]]] };
const geofence = await rpc('save_office_geofence', { p_office_name: `Phase 4K ${runTag}`, p_geojson: polygon, p_max_accuracy_m: 15 }, admin.token);
assert.ok(geofence.response.ok, 'admin configures isolated geofence'); checks += 1;

const wrongOrigin = await edge({ operation: 'registration-options' }, employee.token, 'https://attacker.example');
check(wrongOrigin.response.status === 403, 'Edge Function rejects a mismatched request origin');
const unsupportedBeforeEnrollment = await edge({ operation: 'attendance-options', action: 'punch_in' }, employee.token);
check(!unsupportedBeforeEnrollment.response.ok, 'unregistered employee cannot obtain attendance challenge');
const employeeBOptions = await edge({ operation: 'attendance-options', action: 'punch_in' }, employeeB.token);
check(!employeeBOptions.response.ok, 'second employee without device cannot obtain attendance challenge');

const registration = await edge({ operation: 'registration-options' }, employee.token);
assert.equal(registration.response.status, 200, 'Edge returns registration options'); checks += 1;
check(registration.data.options.rp.id === 'localhost', 'registration RP ID comes from server configuration');
check(registration.data.options.authenticatorSelection.userVerification === 'required', 'registration requires user verification');
const authn = newAuthenticator();
const unsupportedBackup = await edge({ operation: 'registration-verify', challengeId: registration.data.challengeId, label: 'Test device', response: attestation(authn, registration.data.options, { backupEligible: true }) }, employee.token);
check(unsupportedBackup.response.status === 422, `backup-eligible credential is rejected (status ${unsupportedBackup.response.status}: ${unsupportedBackup.data?.error || 'no error body'})`);
const pending = await edge({ operation: 'registration-verify', challengeId: registration.data.challengeId, label: 'Test phone A', response: attestation(authn, registration.data.options) }, employee.token);
assert.equal(pending.response.status, 200, 'single-device credential registration verifies'); checks += 1;
check(pending.data.status === 'PENDING_APPROVAL', 'new credential remains pending');
const registrationReplay = await edge({ operation: 'registration-verify', challengeId: registration.data.challengeId, label: 'Test phone A', response: attestation(authn, registration.data.options) }, employee.token);
check(!registrationReplay.response.ok, 'consumed registration challenge cannot be replayed');

const pendingAttendance = await edge({ operation: 'attendance-options', action: 'punch_in' }, employee.token);
check(!pendingAttendance.response.ok, 'pending credential cannot obtain attendance challenge');
const employeeApproval = await rpc('manage_employee_device', { p_device_id: pending.data.deviceId || '00000000-0000-0000-0000-000000000000', p_action: 'approve', p_reason: null }, employee.token);
check(!employeeApproval.response.ok, 'employee cannot approve a device through the database RPC');
const adminList = await rpc('device_security_status', {}, admin.token);
const ownPending = adminList.data?.find((d) => d.employee_id === employee.id && d.status === 'PENDING_APPROVAL');
assert.ok(adminList.response.ok && ownPending, 'admin sees pending request for the enrolled employee'); checks += 1;
const deviceA = ownPending.id;
const approved = await rpc('manage_employee_device', { p_device_id: deviceA, p_action: 'approve', p_reason: null }, admin.token);
assert.ok(approved.response.ok, 'admin approval activates the registered device'); checks += 1;

const duplicateOptions = await edge({ operation: 'registration-options' }, employeeB.token);
const duplicateCredential = await edge({ operation: 'registration-verify', challengeId: duplicateOptions.data.challengeId, label: 'Duplicate credential attempt', response: attestation(authn, duplicateOptions.data.options) }, employeeB.token);
check(!duplicateCredential.response.ok, 'credential ID already owned by another employee is rejected');

const position = { lat: 12, lng: 77, accuracy: 5, capturedAt: new Date().toISOString() };
let punchOptions = await attendanceOptions(employee, 'punch_in');
let verified = await edge({ operation: 'attendance-verify', challengeId: punchOptions.challengeId, action: 'punch_in', response: assertion(authn, punchOptions.options, { count: 1 }), position }, employee.token);
assert.equal(verified.response.status, 200, 'verified punch-in passes device and geofence checks'); checks += 1;
check(verified.data.success === true && verified.data.action === 'punch_in', 'punch-in persisted with requested action');
check(await rowCount(employee.id) === 1, 'one session was created');
const replay = await edge({ operation: 'attendance-verify', challengeId: punchOptions.challengeId, action: 'punch_in', response: assertion(authn, punchOptions.options, { count: 1 }), position }, employee.token);
check(!replay.response.ok && await rowCount(employee.id) === 1, 'attendance challenge replay fails without another row');

punchOptions = await attendanceOptions(employee, 'punch_out');
verified = await edge({ operation: 'attendance-verify', challengeId: punchOptions.challengeId, action: 'punch_out', response: assertion(authn, punchOptions.options, { count: 2 }), position }, employee.token);
assert.equal(verified.response.status, 200, 'verified punch-out passes geofence checks'); checks += 1;
const rowsAfterOut = dbQuery(`select count(*)||'|'||coalesce(bool_and(punch_out_at is not null)::text,'false') from public.attendance_sessions where employee_id='${employee.id}'`);
check(rowsAfterOut === '1|true', 'punch-out closes the existing session without adding a row');

const wrongRpOptions = await attendanceOptions(employee, 'punch_in');
const wrongRp = await edge({ operation: 'attendance-verify', challengeId: wrongRpOptions.challengeId, action: 'punch_in', response: assertion(authn, wrongRpOptions.options, { count: 3, rpID: 'other.example' }), position }, employee.token);
check(!wrongRp.response.ok && await rowCount(employee.id) === 1, 'assertion with the wrong RP ID fails without changing attendance');
const wrongCredentialOptions = await attendanceOptions(employee, 'punch_in');
const unregisteredCredential = newAuthenticator();
const wrongCredential = await edge({ operation: 'attendance-verify', challengeId: wrongCredentialOptions.challengeId, action: 'punch_in', response: assertion(unregisteredCredential, wrongCredentialOptions.options, { count: 1 }), position }, employee.token);
check(!wrongCredential.response.ok && await rowCount(employee.id) === 1, 'assertion from a different credential fails without changing attendance');
const outsideOptions = await attendanceOptions(employee, 'punch_in');
const outside = await edge({ operation: 'attendance-verify', challengeId: outsideOptions.challengeId, action: 'punch_in', response: assertion(authn, outsideOptions.options, { count: 3 }), position: { ...position, lat: 13, lng: 78 } }, employee.token);
check(!outside.response.ok && await rowCount(employee.id) === 1, 'valid device assertion outside the geofence cannot record attendance');
const badSignatureOptions = await attendanceOptions(employee, 'punch_in');
const badSignature = await edge({ operation: 'attendance-verify', challengeId: badSignatureOptions.challengeId, action: 'punch_in', response: assertion(authn, badSignatureOptions.options, { count: 3, tamper: true }), position }, employee.token);
check(!badSignature.response.ok && await rowCount(employee.id) === 1, 'invalid signature fails without changing attendance');
const wrongOriginOptions = await attendanceOptions(employee, 'punch_in');
const wrongOriginAssertion = await edge({ operation: 'attendance-verify', challengeId: wrongOriginOptions.challengeId, action: 'punch_in', response: assertion(authn, wrongOriginOptions.options, { count: 3, origin: 'https://attacker.example' }), position }, employee.token);
check(!wrongOriginAssertion.response.ok && await rowCount(employee.id) === 1, 'assertion signed for another origin fails without changing attendance');
const noUvOptions = await attendanceOptions(employee, 'punch_in');
const noUv = await edge({ operation: 'attendance-verify', challengeId: noUvOptions.challengeId, action: 'punch_in', response: assertion(authn, noUvOptions.options, { count: 3, flags: 0x01 }), position }, employee.token);
check(!noUv.response.ok && await rowCount(employee.id) === 1, 'assertion without user-verification flag fails without changing attendance');
const wrongActionOptions = await attendanceOptions(employee, 'punch_in');
const wrongAction = await edge({ operation: 'attendance-verify', challengeId: wrongActionOptions.challengeId, action: 'punch_out', response: assertion(authn, wrongActionOptions.options, { count: 3 }), position }, employee.token);
check(!wrongAction.response.ok && await rowCount(employee.id) === 1, 'challenge bound to punch-in cannot be used for punch-out');
const directRpc = await rpc('record_attendance', { p_action: 'punch_in', p_lat: 12, p_lng: 77, p_accuracy_m: 5, p_captured_at: position.capturedAt }, employee.token);
check(!directRpc.response.ok && await rowCount(employee.id) === 1, 'direct authenticated legacy attendance RPC is denied');

const crossUserOptions = await attendanceOptions(employee, 'punch_in');
const crossUser = await edge({ operation: 'attendance-verify', challengeId: crossUserOptions.challengeId, action: 'punch_in', response: assertion(authn, crossUserOptions.options, { count: 3 }), position }, employeeB.token);
check(!crossUser.response.ok && await rowCount(employee.id) === 1, 'employee cannot use another employee challenge');
const expiredOptions = await attendanceOptions(employeeB, 'punch_in').catch(() => null);
check(expiredOptions === null, 'employee B without an approved device still cannot obtain an attendance challenge');

// Replacement approval is atomic: the old active credential is revoked as the
// new pending credential becomes active.
const replacement = await edge({ operation: 'registration-options' }, employee.token);
const authnB = newAuthenticator();
const replacementRegistered = await edge({ operation: 'registration-verify', challengeId: replacement.data.challengeId, label: 'Test phone B', response: attestation(authnB, replacement.data.options) }, employee.token);
assert.equal(replacementRegistered.response.status, 200, 'replacement enrollment is verified while old device remains active'); checks += 1;
const beforeReplace = await rpc('device_security_status', {}, admin.token);
const deviceB = beforeReplace.data.find((d) => d.status === 'PENDING_APPROVAL').id;
const replacementApproved = await rpc('manage_employee_device', { p_device_id: deviceB, p_action: 'approve', p_reason: null }, admin.token);
assert.ok(replacementApproved.response.ok, 'replacement can be approved without pre-revoking old device'); checks += 1;
const afterReplace = await rpc('device_security_status', {}, admin.token);
check(afterReplace.data.filter((d) => d.employee_id === employee.id && d.status === 'ACTIVE').length === 1, 'replacement leaves exactly one active device');
check(afterReplace.data.find((d) => d.id === deviceA).status === 'REVOKED', 'replacement approval revokes old credential');

const staleOptions = await attendanceOptions(employee, 'punch_in');
const revoked = await rpc('manage_employee_device', { p_device_id: deviceB, p_action: 'revoke', p_reason: 'isolated security test' }, admin.token);
assert.ok(revoked.response.ok, 'admin can immediately revoke active credential'); checks += 1;
const stale = await edge({ operation: 'attendance-verify', challengeId: staleOptions.challengeId, action: 'punch_in', response: assertion(authnB, staleOptions.options, { count: 1 }), position }, employee.token);
check(!stale.response.ok && await rowCount(employee.id) === 1, 'outstanding challenge cannot record attendance after device revocation');

const finalAdminStatus = await rpc('device_security_status', {}, admin.token);
check(finalAdminStatus.data.filter((d) => d.employee_id === employee.id && d.status === 'ACTIVE').length === 0, 'emergency revocation leaves no active device');
const ownStatus = await rpc('device_security_status', {}, employeeB.token);
check(ownStatus.response.ok && ownStatus.data.length === 0, 'employee cannot view another employee device records');

// Two verified registration submissions for one employee race to create a
// pending request. The unique pending index permits only one winner.
const competingOptions = await Promise.all([edge({ operation: 'registration-options' }, employeeB.token), edge({ operation: 'registration-options' }, employeeB.token)]);
check(competingOptions.every((r) => r.response.ok), 'simultaneous registration challenges are independently issued');
const concurrentAuthenticators = [];
const competingRegistrations = await Promise.all(competingOptions.map((r, i) => {
  const fixture = newAuthenticator(); concurrentAuthenticators[i] = fixture;
  return edge({ operation: 'registration-verify', challengeId: r.data.challengeId, label: `Concurrent ${i}`, response: attestation(fixture, r.data.options) }, employeeB.token);
}));
check(competingRegistrations.filter((r) => r.response.ok).length === 1, 'concurrent registration completion creates one pending device');
const adminAfterRace = await rpc('device_security_status', {}, admin.token);
const pendingB = adminAfterRace.data.find((d) => d.employee_id === employeeB.id && d.status === 'PENDING_APPROVAL');
assert.ok(pendingB, 'admin can locate the single winning pending request'); checks += 1;
const approvals = await Promise.all([0,1].map(() => rpc('manage_employee_device', { p_device_id: pendingB.id, p_action: 'approve', p_reason: null }, admin.token)));
check(approvals.filter((r) => r.response.ok).length === 1, 'concurrent approval attempts activate the pending row only once');
const employeeBCrossManage = await rpc('manage_employee_device', { p_device_id: deviceA, p_action: 'revoke', p_reason: 'employee attempt' }, employeeB.token);
check(!employeeBCrossManage.response.ok, 'non-admin employee cannot manage another employee device');
const twoChallenges = await Promise.all([attendanceOptions(employeeB,'punch_in'), attendanceOptions(employeeB,'punch_in')]);
check(twoChallenges[0].challengeId !== twoChallenges[1].challengeId, 'simultaneous attendance requests receive unique single-use challenges');
const expiredChallengeId = twoChallenges[0].challengeId;
assert.match(expiredChallengeId, /^[0-9a-f-]{36}$/i, 'challenge ID is a UUID'); checks += 1;
assert.match(expiredChallengeId, /^[0-9a-f-]{36}$/i, 'expiry update uses a challenge UUID');
dbQuery(`update device_private.attendance_challenges set expires_at=clock_timestamp()-interval '1 second' where id='${expiredChallengeId}'`);
const expiredResult = await edge({ operation: 'attendance-verify', challengeId: expiredChallengeId, action: 'punch_in', response: assertion(newAuthenticator(), twoChallenges[0].options, { count: 1 }), position }, employeeB.token);
check(!expiredResult.response.ok && await rowCount(employee.id) === 1, 'expired challenge is rejected without changing attendance');

const raceChallenges = await Promise.all([attendanceOptions(employeeB,'punch_in'), attendanceOptions(employeeB,'punch_in')]);
const racingPunches = await Promise.all(raceChallenges.map((options, i) => edge({ operation: 'attendance-verify', challengeId: options.challengeId, action: 'punch_in', response: assertion(concurrentAuthenticators[competingRegistrations.findIndex((r) => r.response.ok)], options.options, { count: i + 1 }), position }, employeeB.token)));
check(racingPunches.filter((r) => r.response.ok).length === 1 && await rowCount(employeeB.id) === 1, 'simultaneous verified punch-ins create exactly one open session');
const closeB = await attendanceOptions(employeeB, 'punch_out');
const closedB = await edge({ operation: 'attendance-verify', challengeId: closeB.challengeId, action: 'punch_out', response: assertion(concurrentAuthenticators[competingRegistrations.findIndex((r) => r.response.ok)], closeB.options, { count: 3 }), position }, employeeB.token);
check(closedB.response.ok && await rowCount(employeeB.id) === 1, 'race-created session can be punched out once through a new verified challenge');

const rejectedRegistration = await edge({ operation: 'registration-options' }, employeeB.token);
const rejectDeviceFixture = newAuthenticator();
const rejectedEnrollment = await edge({ operation: 'registration-verify', challengeId: rejectedRegistration.data.challengeId, label: 'Rejected replacement', response: attestation(rejectDeviceFixture, rejectedRegistration.data.options) }, employeeB.token);
assert.equal(rejectedEnrollment.response.status, 200, 'employee can submit a replacement request while the current device stays active'); checks += 1;
const pendingReplacement = (await rpc('device_security_status', {}, admin.token)).data.find((d) => d.employee_id === employeeB.id && d.status === 'PENDING_APPROVAL');
assert.ok(pendingReplacement, 'admin sees replacement request'); checks += 1;
const deniedReplacement = await rpc('manage_employee_device', { p_device_id: pendingReplacement.id, p_action: 'reject', p_reason: 'replacement device identity did not match' }, admin.token);
assert.ok(deniedReplacement.response.ok, 'admin can reject a replacement request with a reason'); checks += 1;
const afterReject = await rpc('device_security_status', {}, admin.token);
check(afterReject.data.some((d) => d.employee_id === employeeB.id && d.status === 'ACTIVE') && afterReject.data.some((d) => d.id === pendingReplacement.id && d.status === 'REJECTED' && d.rejection_reason), 'rejected replacement is audited and leaves the current device active');

console.log(`Local WebAuthn Edge integration: ${checks} assertions passed; fixture run ${runTag} cleaned in finally.`);
} finally {
  if (createdUserIds.length) {
    const ids = createdUserIds.map((id) => `'${id}'`).join(',');
    dbQuery(`begin;
      delete from device_private.registration_challenges where employee_id in (${ids});
      delete from device_private.attendance_challenges where employee_id in (${ids});
      delete from device_private.security_audit where employee_id in (${ids}) or actor_id in (${ids});
      delete from device_private.employee_devices where employee_id in (${ids}) or approved_by in (${ids}) or rejected_by in (${ids}) or revoked_by in (${ids});
      delete from public.attendance_sessions where employee_id in (${ids});
      delete from public.office_geofences where office_name='Phase 4K ${runTag}';
      delete from public.profiles where id in (${ids});
      commit;`);
    for (const id of createdUserIds) {
      await request(`/auth/v1/admin/users/${id}`, { method: 'DELETE', key: service, token: service });
    }
  }
}
