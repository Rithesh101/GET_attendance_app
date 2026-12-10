import test from 'node:test';
import assert from 'node:assert/strict';
import { getEmployeeDeviceView, registerDevice, verifyPunch } from '../src/deviceSecurity.js';

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const buffer = (...values) => Uint8Array.from(values).buffer;
function mockBrowser(credential) {
  globalThis.window = { isSecureContext: true, PublicKeyCredential: class {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { credentials: { create: async (args) => { mockBrowser.createArgs = args; return credential; }, get: async (args) => { mockBrowser.getArgs = args; return credential; } } } });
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
  await verifyPunch(client, 'punch_in', position);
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
