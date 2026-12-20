# Phase 4K.4 Mobile WebAuthn Test Matrix

## Environment status

Physical Android and iOS devices are not available to this workspace. All physical-device cases below are **NOT TESTED**. Desktop browser validation does not count as mobile evidence. Do not mark a case complete until the tester records the actual device and ceremony outcome.

The app origin and WebAuthn relying-party ID must be a stable HTTPS staging hostname before enrollment. Configure `APP_ORIGIN` to the exact origin (scheme and host, no path) and `WEBAUTHN_RP_ID` to that hostname. Keep those values unchanged for the duration of testing. Do not enroll devices on an ephemeral tunnel URL. The company must provide/assign the staging hostname and DNS/TLS; production remains untouched. See [Phase 4K.5 staging configuration](PHASE_4K5_STAGING.md) for migrations, Auth redirects, and function secrets.

## Android

| Workflow | Chrome browser | Installed Chrome PWA | Result / evidence |
|---|---|---|---|
| Device registration and user verification | NOT TESTED | NOT TESTED | Record model, Android version, Chrome version, screen-lock method, authenticator prompt and result |
| Administrator approval | NOT TESTED | NOT TESTED | Record approval/rejection actor and resulting employee status |
| Punch-in and punch-out | NOT TESTED | NOT TESTED | Record both results, local time, GPS accuracy and geofence result; no coordinates |
| Device revocation | NOT TESTED | NOT TESTED | Confirm subsequent attendance is denied |
| Device replacement | NOT TESTED | NOT TESTED | Confirm pending replacement blocks attendance until approval and old device is revoked on approval |
| Rejected enrollment | NOT TESTED | NOT TESTED | Record rejection reason and employee-visible status |
| Expired challenge | NOT TESTED | NOT TESTED | Wait beyond challenge expiry and confirm rejection |
| Replay attempt | NOT TESTED | NOT TESTED | Repeat a previously completed assertion and confirm rejection |
| GPS geofence failure | NOT TESTED | NOT TESTED | Deny location, then test outside boundary; both must fail closed |

## iOS

| Workflow | Safari browser | Home Screen PWA | Result / evidence |
|---|---|---|---|
| Device registration and user verification | NOT TESTED | NOT TESTED | Record model, iOS version, Safari version, installation mode, authenticator prompt and result |
| Administrator approval | NOT TESTED | NOT TESTED | Record approval/rejection actor and resulting employee status |
| Punch-in and punch-out | NOT TESTED | NOT TESTED | Record both results, local time, GPS accuracy and geofence result; no coordinates |
| Device revocation | NOT TESTED | NOT TESTED | Confirm subsequent attendance is denied |
| Device replacement | NOT TESTED | NOT TESTED | Confirm pending replacement blocks attendance until approval and old device is revoked on approval |
| Rejected enrollment | NOT TESTED | NOT TESTED | Record rejection reason and employee-visible status |
| Expired challenge | NOT TESTED | NOT TESTED | Wait beyond challenge expiry and confirm rejection |
| Replay attempt | NOT TESTED | NOT TESTED | Repeat a previously completed assertion and confirm rejection |
| GPS geofence failure | NOT TESTED | NOT TESTED | Deny location, then test outside boundary; both must fail closed |

## Tester record

Duplicate this section for each device/install combination.

- Date/time and tester:
- Device model and OS version:
- Browser/version:
- Browser tab or installed PWA:
- Authenticator offered and user-verification behavior:
- Registration / approval result:
- Punch-in / punch-out result:
- Revocation / replacement / rejection result:
- Expiry / replay / geofence-failure result:
- Sanitized client or Edge error (never include credentials, tokens, challenges or location coordinates):

