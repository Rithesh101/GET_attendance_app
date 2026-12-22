const bytesFromUrl = (value) => Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=')), c => c.charCodeAt(0));
const urlFromBytes = (value) => {
  const bytes = new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
};
const assertAvailable = () => {
  if (!window.isSecureContext || !navigator.credentials || !window.PublicKeyCredential) throw new Error('This browser does not support secure device verification. Use a supported smartphone browser over HTTPS.');
};
export function isSupportedSmartphoneBrowser(nav = navigator) {
  if (nav.userAgentData?.mobile === true) return true;
  const ua = nav.userAgent || '';
  return /iPhone|iPod|Android.*Mobile|Mobile.*Android|Windows Phone/i.test(ua);
}
const assertSmartphone = () => {
  if (!isSupportedSmartphoneBrowser()) {
    throw new Error('Device registration is limited to smartphones. Open Office Attendance on your personal iPhone or Android phone to register it. Laptop and desktop registration is not supported.');
  }
};
export function getEmployeeDeviceView(devices = []) {
  const active = devices.find((device) => device.status === 'ACTIVE') || null;
  const pending = devices.find((device) => device.status === 'PENDING_APPROVAL') || null;
  const latest = devices[0] || null;
  if (active && pending) return {
    active, pending, latest, status: 'Active device',
    detail: 'A replacement is pending administrator approval. Your approved phone remains active until the replacement is approved.',
  };
  if (active) return { active, pending, latest: active, status: 'Active device', detail: '' };
  if (pending) {
    const replacement = devices.some((device) => device.status === 'REVOKED');
    return {
      active, pending, latest,
      status: replacement ? 'Replacement requested — pending admin approval' : 'Registration pending admin approval',
      detail: 'This phone cannot record attendance until an administrator approves it.',
    };
  }
  if (!latest) return { active, pending, latest, status: 'No device registered', detail: '' };
  if (latest.status === 'ACTIVE') return { active: latest, pending, latest, status: 'Active device', detail: '' };
  if (latest.status === 'REJECTED') return { active, pending, latest, status: 'Registration rejected', detail: latest.rejection_reason || '' };
  if (latest.status === 'REVOKED') return { active, pending, latest, status: 'Device revoked', detail: latest.revocation_reason || '' };
  return { active, pending, latest, status: 'Device status unavailable', detail: '' };
}
const edge = async (supabase, payload) => {
  const { data, error } = await supabase.functions.invoke('device-security', { body: payload });
  if (error) {
    let detail = data?.error;
    try { detail ||= (await error.context?.clone?.().json())?.error; } catch { /* use the generic function error */ }
    throw new Error(detail || error.message || 'Device security request failed.');
  }
  if (data?.error) throw new Error(data.error);
  return data;
};
function serializeRegistration(credential) {
  return { id: credential.id, rawId: urlFromBytes(credential.rawId), type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    response: { clientDataJSON: urlFromBytes(credential.response.clientDataJSON), attestationObject: urlFromBytes(credential.response.attestationObject), transports: credential.response.getTransports?.() || [] },
    clientExtensionResults: credential.getClientExtensionResults() };
}
function serializeAssertion(credential) {
  return { id: credential.id, rawId: urlFromBytes(credential.rawId), type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment,
    response: { clientDataJSON: urlFromBytes(credential.response.clientDataJSON), authenticatorData: urlFromBytes(credential.response.authenticatorData), signature: urlFromBytes(credential.response.signature), userHandle: credential.response.userHandle ? urlFromBytes(credential.response.userHandle) : null },
    clientExtensionResults: credential.getClientExtensionResults() };
}
export async function registerDevice(supabase, label) {
  assertAvailable();
  assertSmartphone();
  const { challengeId, options } = await edge(supabase, { operation: 'registration-options' });
  options.challenge = bytesFromUrl(options.challenge);
  options.user.id = bytesFromUrl(options.user.id);
  options.excludeCredentials = (options.excludeCredentials || []).map(c => ({ ...c, id: bytesFromUrl(c.id) }));
  let credential;
  try { credential = await navigator.credentials.create({ publicKey: options }); }
  catch (error) {
    if (error?.name === 'NotSupportedError') throw new Error('This smartphone cannot provide a compatible device-bound platform authenticator. Attendance remains unavailable on this device.');
    if (error?.name === 'NotAllowedError') throw new Error('Device registration was cancelled.');
    throw error;
  }
  if (!credential) throw new Error('Device registration was cancelled.');
  return edge(supabase, { operation: 'registration-verify', challengeId, response: serializeRegistration(credential), label });
}
const DEVICE_SECURITY_MODE = import.meta.env?.VITE_DEVICE_SECURITY_MODE || 'legacy';
const VALID_DEVICE_SECURITY_MODES = new Set(['legacy', 'enrollment', 'enforced']);

export function getDeviceSecurityMode() {
  return DEVICE_SECURITY_MODE;
}

async function recordLegacyPunch(supabase, action, position, rpcName = 'record_attendance') {
  const { data, error } = await supabase.rpc(rpcName, {
    p_action: action,
    p_lat: position.lat,
    p_lng: position.lng,
    p_accuracy_m: position.accuracy,
    p_captured_at: position.capturedAt,
  });
  if (error) throw new Error(error.message || 'Legacy attendance could not be recorded.');
  return data;
}

async function shouldUseEnrollmentFallback(supabase) {
  const { data, error } = await supabase.rpc('device_security_status');
  if (error || !Array.isArray(data)) {
    throw new Error('Device enrollment status could not be verified. Attendance was not recorded; refresh or contact the administrator.');
  }
  let ownDevices = data;
  if (data.some((device) => Object.prototype.hasOwnProperty.call(device, 'employee_id'))) {
    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData?.user?.id) {
      throw new Error('Your account could not be verified. Attendance was not recorded; sign in again.');
    }
    ownDevices = data.filter((device) => device.employee_id === authData.user.id);
  }
  if (ownDevices.some((device) => device.status === 'ACTIVE')) return false;
  if (ownDevices.some((device) => device.status === 'REJECTED' || device.status === 'REVOKED')) {
    throw new Error('Your device is rejected or revoked. Contact the administrator to resolve device access before punching attendance.');
  }
  if (ownDevices.length === 0 || ownDevices.some((device) => device.status === 'PENDING_APPROVAL')) return true;
  throw new Error('Your device status is not eligible for attendance. Contact the administrator.');
}

export async function verifyPunchForMode(supabase, action, position, mode) {
  if (!VALID_DEVICE_SECURITY_MODES.has(mode)) throw new Error('Device-security rollout mode is invalid. Contact the administrator.');
  if (mode === 'legacy') return recordLegacyPunch(supabase, action, position);
  if (mode === 'enrollment' && await shouldUseEnrollmentFallback(supabase)) {
    return recordLegacyPunch(supabase, action, position, 'record_attendance_enrollment');
  }
  assertAvailable();
  const { challengeId, options } = await edge(supabase, { operation: 'attendance-options', action });
  options.challenge = bytesFromUrl(options.challenge);
  options.allowCredentials = (options.allowCredentials || []).map(c => ({ ...c, id: bytesFromUrl(c.id) }));
  let credential;
  try { credential = await navigator.credentials.get({ publicKey: options }); }
  catch (error) {
    if (error?.name === 'NotSupportedError') throw new Error('This browser cannot verify the registered device. Use a supported smartphone browser over HTTPS.');
    if (error?.name === 'NotAllowedError') throw new Error('No approved attendance passkey was found on this device, or device verification was cancelled. Use your registered smartphone, or request a device replacement from My profile on this device. Attendance was not recorded.');
    throw error;
  }
  if (!credential) throw new Error('Device verification was cancelled. No attendance was recorded.');
  return edge(supabase, { operation: 'attendance-verify', challengeId, action, response: serializeAssertion(credential), position });
}

export async function verifyPunch(supabase, action, position) {
  return verifyPunchForMode(supabase, action, position, getDeviceSecurityMode());
}
