# Phase 4K.9 implementation

## Implemented

- A Vite-development-only synthetic analytics workspace is available at `http://localhost:5173/?demo=1`. It is selected before the authenticated application mounts. It uses an in-memory deterministic dataset and has no Supabase client calls; the reset button regenerates the same dataset.
- Demo filters: 7 days, 30 days, custom dates, employee multi-select, department, and account status. Visible widgets can be toggled and reordered; visibility is stored in browser local storage. Reset restores the default layout and filters.
- KPI cards, daily volumes, daily duration, weekly employee averages, monthly employee averages, employee comparison, attendance calendar, completion distribution, employee details, date drill-through, and CSV export derive from the active synthetic filters.
- Transient application feedback is tagged with its active section, hidden when another section is open, cleared on navigation, and expires after seven seconds.
- Added an admin-only audited leave override and separate revocation SQL migration. It does not update or create attendance session events. The migration is applied to local development only; staging and production were not accessed.
- Device binding was reviewed against the current Edge Function, client module, and `device_private` schema. Existing WebAuthn behavior was preserved.

## Isolation and activation

Run `npm run dev`, then open `http://localhost:5173/?demo=1`. The switch is gated by `import.meta.env.DEV`; production builds do not select this workspace even if the query parameter is present. The data is generated in memory from seed 409, is not stored in Supabase, does not create Auth users, and is labeled `DEMO DATA` in the workspace and export. Remove `?demo=1` to use the normal authenticated app.

The dataset contains four fictional names, `@example.invalid` addresses and 30 consecutive dates (2026-11-09 through 2026-12-08). It includes completed and incomplete sessions, varied punch times, approved synthetic leave, illustrative working-day omissions and illustrative weekend non-working days. The synthetic calendar is explicitly a Monday-Friday demo assumption and must not be mistaken for the organization's policy.

## Leave and absence dependencies

The repository currently has no work calendar, holiday calendar, approved leave table, or schedule/grace-period policy. Therefore the real employee/admin app does not classify missing sessions as absences and does not offer a live leave approval UI. The demo displays an illustrative calendar and policy-dependent synthetic absences only. The migration defines a secure, auditable backend workflow for an admin to attest an absent date range as approved leave, including actor, reason, prior/new status and reversal. Phase 4K.10 applied this migration only to the backed-up local development database. A production leave workflow still needs integration with calendar rules and an admin UI.

## Database and operational safety

No database was reset and no production or staging service was accessed. Existing user changes were preserved. Phase 4K.10 backed up all local databases and globals before applying the pending local migration chain. The additive leave migration grants authenticated callers only two narrowly scoped RPCs; direct table access remains revoked and RLS is enabled. Admin checks, employee self-approval rejection, serialized overlapping-duplicate rejection, date bounds, and separate revocation audit are in the database functions. SQL regression file: `supabase/tests/attendance_leave_override.test.sql`; the suite passed 23/23 locally.

## Current limitations

The authenticated Team & Reports page still uses its existing recorded-session dashboard, not the full synthetic analytics component. The demo workspace is a local management demonstration, not a replacement attendance source. It does not prove company calendar rules or serve employee work records. There is no employee-facing leave request/approval UI, nor an admin UI wired to the new leave RPCs. Bars/dots switch on the generic date series; the separate punch-volume view remains bars. Mobile WebAuthn has not been physically validated. Do not claim a full paid-platform replacement until company workflows and policies are validated.

## Verification status

See `DEMO_DATA_GUIDE.md` and `ATTENDANCE_ANALYTICS_METRICS.md` for demo and calculation details.

## Verification results

- `npm test`: passed, 34 tests (including 5 demo-data checks and feedback scoping regression).
- `npm run build`: passed. Inspected production assets; synthetic employee names/demo labels are absent.
- Reporting worker `python -m unittest discover -s tests -v`: passed, 38 tests.
- `git diff --check`: no whitespace errors; Git printed only existing line-ending conversion warnings.
- Local SQL verification and migrations are detailed in `PHASE_4K10_LOCAL_VALIDATION.md`. The leave suite passed 23/23. No database reset or application-data changes were made.
- Mobile WebAuthn: not physically tested on Android or iOS.
- Screenshots: not captured; this turn focused on local database validation. No image attachments accompanied the pasted request.
