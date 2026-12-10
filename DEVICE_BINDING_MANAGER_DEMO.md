# Device binding: manager demonstration

## Current flow in this repository

1. An active employee opens the employee device-security section over HTTPS in a browser supporting WebAuthn platform credentials.
2. The browser calls the `device-security` Edge Function. The server issues and stores a random registration challenge with a five-minute expiry.
3. The server creates registration options requiring platform attachment, resident key, and user verification. The browser requests the ceremony from the platform authenticator.
4. The browser sends the credential response. The Edge Function verifies origin, RP ID, challenge and user verification with SimpleWebAuthn.
5. The server rejects credentials reported as multi-device or backed up, then stores the credential through a narrowly scoped database RPC. New registrations stay pending until an administrator approves them.
6. On punch, the server issues a two-minute challenge scoped to employee, active device, and punch action. The browser asks the registered credential to sign an assertion.
7. The server verifies the assertion, user-verification flag, origin, RP ID, challenge and credential. The database commit RPC consumes the challenge, checks device status and counter, then calls the attendance writer atomically.
8. Device admin actions approve/reject/revoke through an admin-checked RPC. Replacement approval revokes the previous active device. The employee requests replacement by registering a new device; the admin approves it.

## Fields actually stored

Table: `device_private.employee_devices` from migration `20261208011200_employee_device_security.sql`.

| Field | Purpose |
| --- | --- |
| `credential_id` | Identifies the authenticator credential during assertion verification; unique. |
| `public_key` | Public verification key; used to check signatures. It is not a biometric or private key. |
| `employee_id` | Links the credential to its employee profile. |
| `status` | Lifecycle state: pending approval, active, rejected, or revoked. |
| `device_type` | Enforces the stored `singleDevice` policy. |
| `backup_eligible`, `backed_up` | Retained authenticator metadata; schema constraints require both false. The Edge Function rejects reported multi-device/backed-up credentials. |
| `counter` | Authenticator signature counter, updated monotonically when supported. Zero is permitted. |
| `transports` | Browser/WebAuthn transport hints for credential access. |
| `device_label` | Human-readable employee/admin label, not hardware attestation. |
| `created_at`, `approved_at`, `approved_by`, `rejected_at`, `rejected_by`, `revoked_at`, `revoked_by`, `updated_at` | Lifecycle timestamps and administrator actors. |
| `rejection_reason`, `revocation_reason` | Admin lifecycle explanation. |

Challenges are stored separately with employee/device/action, random challenge, expiry and consumption time. Security audit records store lifecycle and verification events.

## Privacy boundaries and limits

The browser and server do not receive or read a fingerprint image/template, face image/template, screen-lock PIN/password, or authenticator private key. The authenticator performs local user verification and returns cryptographic proof. WebAuthn does not independently establish a person's legal identity. Device lending remains a residual risk. GPS geofencing can be spoofed and does not establish identity. The current code explicitly refuses backup-eligible or backed-up/multi-device credentials and persists false metadata; platform behavior must still be verified on physical devices.

## Safe manager demonstration checklist

- Use a disposable employee account and a non-production HTTPS test environment with a dedicated RP ID and allowed origin.
- Enroll one supported Android/iOS platform authenticator, then have an administrator approve it.
- Demonstrate a punch challenge and successful server verification; confirm one attendance record was written.
- Demonstrate a failed/cancelled ceremony and confirm it creates no attendance record.
- Demonstrate admin revocation and replacement approval with a disposable account.
- Verify audit entries, challenge consumption, and that raw biometric/PIN information is never requested or stored.
- Do not claim mobile validation until physically tested on both Android and iOS. This code review is not physical-device validation.
