import test from 'node:test';
import assert from 'node:assert/strict';
import { getEmployeeDeviceView, registerDevice, verifyPunch, verifyPunchForMode } from '../src/deviceSecurity.js';

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const buffer = (...values) => Uint8Array.from(values).buffer;
function mockBrowser(credential) {
  globalThis.window = { isSecureContext: true, PublicKeyCredential: class {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36', credentials: { create: async (args) => { mockBrowser.createArgs = args; return credential; }, get: async (args) => { mockBrowser.getArgs = args; return credential; } } } });
}
function credential(kind = 'assertion') {
  return { id: 'credential-id', rawId: buffer(1,2,3), type: 'public-key', authenticatorAttachment: 'platform', getClientExtensionResults: () => ({}),
    response: kind === 'registration' ? { clientDataJSON: buffer(4), attestationObject: buffer(5), getTransports: () => ['internal'] } : { clientDataJSON: buffer(4), authenticatorData: buffer(5), signature: buffer(6), userHandle: null } };
}

test('an existing active phone stays active while a replacement waits for admin approval', () => {
  const view = getEmployeeDeviceView([
    { status: 'PENDING_APPROVAL', device_label: 'Replacement' },
    { status: 'ACTIVE', device_label: 'Current phone' },
  ]);
  assert.equal(view.status, 'Active device');
  assert.match(view.detail, /remains active/i);
  assert.equal(view.active.device_label, 'Current phone');
  assert.ok(view.pending);
});

test('a first enrollment remains blocked while it is pending approval', () => {
  const view = getEmployeeDeviceView([{ status: 'PENDING_APPROVAL' }]);
  assert.equal(view.status, 'Registration pending admin approval');
  assert.match(view.detail, /cannot record attendance/i);
});

test('registration asks the browser for the server challenge and sends only the ceremony result', async () => {
  mockBrowser(credential('registration'));
  const calls = [];
  const client = { functions: { invoke: async (_name, { body }) => { calls.push(body); return calls.length === 1
    ? { data: { challengeId: 'reg-1', options: { challenge: b64([8]), user: { id: b64([9]) }, rp: { id: 'office.example' }, pubKeyCredParams: [], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' } } }, error: null }
    : { data: { status: 'PENDING_APPROVAL' }, error: null }; } } };
  const result = await registerDevice(client, 'Personal smartphone');
  assert.deepEqual(result, { status: 'PENDING_APPROVAL' });
  assert.deepEqual([...new Uint8Array(mockBrowser.createArgs.publicKey.challenge)], [8]);
  assert.equal(mockBrowser.createArgs.publicKey.authenticatorSelection.userVerification, 'required');
  assert.equal(calls[1].operation, 'registration-verify');
  assert.equal(calls[1].response.response.attestationObject, b64([5]));
  assert.equal(calls[1].label, 'Personal smartphone');
  assert.equal('deviceVerified' in calls[1], false);
});

test('punch obtains an action challenge and forwards assertion plus GPS without a trust boolean', async () => {
  mockBrowser(credential());
  const calls = [];
  const client = { functions: { invoke: async (_name, { body }) => { calls.push(body); return calls.length === 1
    ? { data: { challengeId: 'attendance-1', options: { challenge: b64([7]), userVerification: 'required', allowCredentials: [{ id: b64([2]), type: 'public-key' }] } }, error: null }
    : { data: { success: true, action: 'punch_in' }, error: null }; } } };
  const position = { lat: 1, lng: 2, accuracy: 4, capturedAt: '2026-12-08T00:00:00Z' };
  await verifyPunchForMode(client, 'punch_in', position, 'enforced');
  assert.equal(mockBrowser.getArgs.publicKey.userVerification, 'required');
  assert.deepEqual([...new Uint8Array(mockBrowser.getArgs.publicKey.allowCredentials[0].id)], [2]);
  assert.equal(calls[1].action, 'punch_in');
  assert.deepEqual(calls[1].position, position);
  assert.equal('deviceVerified' in calls[1], false);
});

test('device registration fails closed in an insecure or unsupported browser context', async () => {
  globalThis.window = { isSecureContext: false, PublicKeyCredential: class {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { credentials: { create: async () => null } } });
  let called = false;
  await assert.rejects(registerDevice({ functions: { invoke: async () => { called = true; } } }, 'Phone'), /HTTPS/);
  assert.equal(called, false);
});


function routingClient({ devices = [], statusError = null, rpcData = { success: true, action: 'punch_in', record_id: 'legacy-1', recorded_at: '2026-12-21T10:00:00Z' } } = {}) {
  const calls = [];
  let edgeCallCount = 0;
  return {
    calls,
    auth: { getUser: async () => ({ data: { user: { id: 'admin-1' } }, error: null }) },
    rpc: async (name, args) => {
      calls.push({ type: 'rpc', name, args });
      if (name === 'device_security_status') return { data: devices, error: statusError };
      if (name === 'record_attendance' || name === 'record_attendance_enrollment') return { data: rpcData, error: null };
      throw new Error('Unexpected RPC: ' + name);
    },
    functions: { invoke: async (_name, { body }) => {
      calls.push({ type: 'edge', body });
      edgeCallCount += 1;
      return edgeCallCount === 1
        ? { data: { challengeId: 'attendance-1', options: { challenge: b64([7]), userVerification: 'required', allowCredentials: [{ id: b64([2]), type: 'public-key' }] } }, error: null }
        : { data: { success: true, action: 'punch_in', record_id: 'device-1', recorded_at: '2026-12-21T10:00:00Z' }, error: null };
    } },
  };
}

const testPosition = { lat: 1, lng: 2, accuracy: 4, capturedAt: '2026-12-21T10:00:00Z' };

test('legacy mode continues to use the geofence-validated legacy RPC', async () => {
  const client = routingClient();
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'legacy');
  assert.equal(result.record_id, 'legacy-1');
  assert.equal(client.calls.length, 1);
  assert.equal(client.calls[0].name, 'record_attendance');
});

test('enrollment mode permits legacy punch when no device has been registered', async () => {
  const client = routingClient({ devices: [] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment');
  assert.equal(result.record_id, 'legacy-1');
  assert.deepEqual(client.calls.map((call) => call.name), ['device_security_status', 'record_attendance_enrollment']);
});

test('enrollment mode permits legacy punch while first device enrollment is pending', async () => {
  const client = routingClient({ devices: [{ status: 'PENDING_APPROVAL' }] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment');
  assert.equal(result.record_id, 'legacy-1');
  assert.equal(client.calls.at(-1).name, 'record_attendance_enrollment');
});

test('enrollment mode uses WebAuthn when an approved device exists', async () => {
  mockBrowser(credential());
  const client = routingClient({ devices: [{ status: 'ACTIVE' }] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment');
  assert.equal(result.record_id, 'device-1');
  assert.equal(client.calls.some((call) => call.name === 'record_attendance' || call.name === 'record_attendance_enrollment'), false);
  assert.equal(client.calls.some((call) => call.type === 'edge'), true);
});

test('enrollment mode blocks rejected or revoked devices instead of silently falling back', async () => {
  for (const status of ['REJECTED', 'REVOKED']) {
    const client = routingClient({ devices: [{ status }] });
    await assert.rejects(verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment'), /rejected or revoked/i);
    assert.equal(client.calls.some((call) => call.name === 'record_attendance'), false);
  }
});

test('enrollment mode does not fall back when a pending request coexists with a rejected device', async () => {
  const client = routingClient({ devices: [{ status: 'PENDING_APPROVAL' }, { status: 'REJECTED' }] });
  await assert.rejects(verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment'), /rejected or revoked/i);
  assert.equal(client.calls.some((call) => call.name === 'record_attendance'), false);
});

test('enrollment mode fails closed when device status cannot be checked', async () => {
  const client = routingClient({ statusError: new Error('database unavailable') });
  await assert.rejects(verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment'), /status could not be verified/i);
  assert.equal(client.calls.some((call) => call.name === 'record_attendance'), false);
});

test('enforced mode never calls the legacy RPC', async () => {
  mockBrowser(credential());
  const client = routingClient({ devices: [] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enforced');
  assert.equal(result.record_id, 'device-1');
  assert.equal(client.calls.some((call) => call.name === 'record_attendance'), false);
});

test('unknown rollout mode fails closed', async () => {
  const client = routingClient();
  await assert.rejects(verifyPunchForMode(client, 'punch_in', testPosition, 'unexpected'), /mode is invalid/i);
  assert.equal(client.calls.length, 0);
});


test('admin enrollment routing considers only the signed-in admin device', async () => {
  const client = routingClient({ devices: [
    { employee_id: 'employee-1', status: 'ACTIVE' },
    { employee_id: 'admin-1', status: 'PENDING_APPROVAL' },
  ] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment');
  assert.equal(result.record_id, 'legacy-1');
  assert.equal(client.calls.some((call) => call.name === 'record_attendance_enrollment'), true);
});

test('admin with an active own device must use WebAuthn even when other devices are pending', async () => {
  mockBrowser(credential());
  const client = routingClient({ devices: [
    { employee_id: 'employee-1', status: 'PENDING_APPROVAL' },
    { employee_id: 'admin-1', status: 'ACTIVE' },
  ] });
  const result = await verifyPunchForMode(client, 'punch_in', testPosition, 'enrollment');
  assert.equal(result.record_id, 'device-1');
  assert.equal(client.calls.some((call) => call.name === 'record_attendance'), false);
});

test('device registration is blocked on desktop before a server challenge is requested', async () => {
  globalThis.window = { isSecureContext: true, PublicKeyCredential: class {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0', credentials: { create: async () => { throw new Error('must not be called'); } } } });
  let called = false;
  const client = { functions: { invoke: async () => { called = true; return { data: {}, error: null }; } } };
  await assert.rejects(registerDevice(client, 'Laptop'), /limited to smartphones/i);
  assert.equal(called, false);
});
