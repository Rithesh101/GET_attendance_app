# Manager phone acceptance checklist

Run only after the final staging HTTPS URL, project ref, Auth redirects, hosted DB connectivity and function deployment have been verified. Use synthetic employee data and controlled mailboxes. Use a physical Android/iPhone; desktop emulation does not count. Record phone model, OS/browser, app revision, pseudonymous account, timestamp, redacted evidence and PASS, FAIL, or NOT TESTED for every row.

| ID | Physical-phone test | Expected result | Evidence (redacted) | Status |
|---|---|---|---|---|
| T01 | Manager signs in as the first staging administrator | Admin dashboard opens on the staging HTTPS origin | Origin, app revision, pseudonymous role | NOT TESTED |
| T02 | Admin invites a synthetic employee | Invitation is linked to a genuine staging Auth identity and reaches the controlled inbox | Invitation status/audit ID; no link token | NOT TESTED |
| T03 | Employee follows invitation and sets a compliant password | Invitation is accepted and profile is active as configured | Profile state; no password/token | NOT TESTED |
| T04 | Employee signs in and updates permitted profile fields | Employee dashboard opens; role/active fields remain protected | Result and safe denial evidence | NOT TESTED |
| T05 | Employee enrolls their personal smartphone | Device enters the expected pending/approval state for the staging RP ID | Device state, OS/browser, audit ID | NOT TESTED |
| T06 | Employee completes WebAuthn verification | Valid device assertion is accepted; invalid/replayed challenge is rejected | Outcome and safe audit ID; no assertion bytes | NOT TESTED |
| T07 | Employee punches in inside the office geofence | Attendance session opens after WebAuthn and GPS validation | Session ID/time and test label; minimal location data | NOT TESTED |
| T08 | Employee punches out | The same session closes after fresh verification | Session state/time | NOT TESTED |
| T09 | Employee opens their attendance dashboard | Only their own attendance and allowed aggregates appear | Redacted screenshot | NOT TESTED |
| T10 | Admin views the employee on the team dashboard | Synthetic staging attendance appears for the team | Redacted screenshot and project ref | NOT TESTED |
| T11 | Admin filters attendance and downloads CSV | CSV matches the selected synthetic range and permissions | Synthetic CSV and row count | NOT TESTED |
| T12 | Employee requests password recovery | Link resolves only to the staging HTTPS recovery route; reset and sign-in work | Host and result; no token/password | NOT TESTED |
| T13 | Employee attempts a punch from an unknown or revoked device | Request is rejected and no attendance row changes | Safe error and unchanged count | NOT TESTED |
| T14 | Employee attempts a punch outside the office boundary or with invalid location accuracy | Request is rejected and no attendance row changes | Case label and unchanged count; avoid retaining precise location | NOT TESTED |
| T15 | Employee attempts to read another employee's records | No other employee data is returned | Redacted denial/result | NOT TESTED |
| T16 | Admin deactivates/reactivates an employee and changes an allowed role | Changes require the existing reasons/permissions, are audited, and inactive users cannot punch | Result, audit ID, safe rejection | NOT TESTED |
| T17 | Employee replaces a device | Replacement follows administrator approval; revoked device is rejected | Device states and audit IDs | NOT TESTED |
| T18 | Admin/worker reports and authorized email workflows | Report preview works without SMTP; any later one-time send reaches only a controlled staging mailbox | Dry-run metadata; send evidence only after separate approval | NOT TESTED |

## Completion record

- [ ] Stable HTTPS hostname verified on both target phone platforms.
- [ ] T01–T18 recorded as PASS, FAIL, or NOT TESTED; unresolved failures have owner and disposition.
- [ ] Hosted SQL suite and executor privilege audit pass.
- [ ] Staging project, database hosts, function secrets and worker credentials are staging-only.
- [ ] Reporting timers remain disabled; no email is sent before separate approval.
- [ ] Manager acceptance, support contact and defect list are recorded.
