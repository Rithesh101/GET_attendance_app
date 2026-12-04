# Office Attendance PWA

A small internal attendance PWA for a team of up to 10 people. Employees sign in and punch in/out using a fresh high-accuracy browser location. The database validates the submitted position against an administrator-drawn office polygon before it creates or closes an attendance session.

> **Important limitation:** Browser GPS is not cryptographic proof of physical presence. A modified device can spoof coordinates. This design prevents ordinary out-of-bound punches and fails closed when accuracy is poor, but it is not equivalent to a managed-device attestation or biometric attendance terminal. Test it at the real office before using the records for payroll.

## Stack

- React + Vite frontend
- PWA manifest and service worker
- Supabase Auth + PostgreSQL + PostGIS
- Leaflet + OpenStreetMap tiles for drawing the perimeter
- Supabase SQL RPC for server-side validation and attendance writes

## Architecture

```text
Employee phone / desktop browser (PWA)
       |  Supabase Auth session + fresh GPS coordinates
       v
React app  -----------------------> Supabase Auth
       |
       | RPC: record_attendance(action, lat, lng, accuracy, captured_at)
       v
Postgres function (SECURITY DEFINER)
       |-- confirms authenticated active employee
       |-- rejects stale location readings (>45 seconds)
       |-- rejects accuracy worse than office threshold (default 15 m)
       |-- checks point is inside configured polygon
       |-- checks reported accuracy radius does not touch/cross polygon edge
       |-- enforces one open session per employee
       |-- uses database clock for official punch timestamp
       v
attendance_sessions (PostgreSQL + RLS)
       ^
       | Admin-only reporting and polygon configuration
Single administrator dashboard
```

The browser never writes attendance rows directly. RLS has no client insert/update/delete policy on `attendance_sessions`; all writes go through the database RPC. The browser sends the coordinates it received, but the database—not the browser—decides whether they pass the configured checks and generates the official timestamp.

## Database model

| Table | Purpose |
|---|---|
| `profiles` | One profile per Supabase Auth user; name, email, department, role, active flag |
| `office_geofences` | Single active office polygon (PostGIS geometry), office name and max GPS accuracy |
| `attendance_sessions` | One row per work session with punch-in/out timestamps and coordinates/accuracy |

A partial unique index ensures an employee cannot have two simultaneously open sessions. The database function rejects punch-out when no open session exists and punch-in when one is already open.

## Geofence validation rules

Defaults in this starter:

1. Employee must be authenticated and have an active `profiles` row.
2. Browser requests a fresh high-accuracy reading (`enableHighAccuracy: true`, `maximumAge: 0`, timeout 20 seconds).
3. Reading must be no more than 45 seconds old when it reaches the database.
4. GPS accuracy must be at or better than the office setting (default ±15 m; admin can choose 10, 15, 20 or 30 m in the UI; database accepts 5–100 m).
5. Point must be covered by the office polygon.
6. Distance from the reported point to the polygon boundary must be at least the reported accuracy radius. This is a conservative fail-closed approximation: if the uncertainty radius reaches the boundary, the punch is rejected.
7. Database `clock_timestamp()` is used for the official attendance time. Client clock is not used as the punch timestamp.
8. If any validation fails, the function raises an error and creates/updates no attendance session.

GPS accuracy is an estimate, not a guaranteed error bound. Tall buildings, indoor positioning, device settings and spoofing can affect results. A strict boundary may reject legitimate employees near walls or where indoor GPS is weak. Tune the accuracy threshold only after on-site tests; widening it increases false-accept risk.

## Setup

### 1. Create Supabase project

1. Create a Supabase project.
2. In **Database → Extensions**, enable **PostGIS** (use the `extensions` schema if prompted).
3. Open **SQL Editor** and run `supabase/migrations/001_initial.sql`.
4. In **Authentication → Providers**, enable Email/password sign-in. Disable public sign-up if the team should be invite-only.
5. Copy the Project URL and the publishable/anon key from Project Settings → API.

### 2. Create the administrator and employee accounts

Create users from Supabase **Authentication → Users → Add user**. For each user, copy the Auth user UUID and run an insert in SQL Editor. Example:

```sql
insert into public.profiles (id, full_name, email, department, role, is_active)
values
  ('AUTH-USER-UUID-HERE', 'Office Administrator', 'admin@company.example', 'Operations', 'admin', true);
```

For each employee, add a row with role `'employee'`:

```sql
insert into public.profiles (id, full_name, email, department, role, is_active)
values
  ('AUTH-USER-UUID-HERE', 'Employee Name', 'employee@company.example', 'Engineering', 'employee', true);
```

Only create one administrator. Do not expose the Supabase service-role/secret key in the frontend. The initial user/profile provisioning is intentionally done in the Supabase dashboard, not from a public sign-up form.

### 3. Configure and run the app

```bash
cp .env.example .env
# Edit .env with your Supabase URL and publishable/anon key
npm install
npm run dev
```

Open the Vite URL, sign in as the administrator, and use **Office boundary**. Click at least three points around the permitted building perimeter in order, then save. The app closes the polygon automatically. Use the map's zoom controls for accuracy. The map tiles require an internet connection and OpenStreetMap attribution is included.

### 4. Deploy and install as a PWA

Deploy the Vite `dist` folder to an HTTPS static host (Cloudflare Pages is one option):

```bash
npm run build
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as build environment variables in the host. For a Git-connected Cloudflare Pages project, use build command `npm run build` and output directory `dist`. HTTPS is required for browser geolocation. On Android Chrome, open the deployed URL and choose **Install app** / **Add to Home screen**. On iPhone Safari, use **Share → Add to Home Screen**.

## Operational notes

- Location is requested only when the employee taps Punch in or Punch out. There is no background tracking.
- The app requires network access for sign-in and attendance RPC; offline punches are not queued because their location/time cannot be independently validated at the time of arrival.
- The service worker caches the basic app shell, not private attendance data.
- The current app includes employee login, punch actions, personal recent history, admin polygon setup, team list, monthly CSV export and attendance overview.
- Employee account creation is currently an administrator task in Supabase Auth + the `profiles` table. This is suitable for a 10-person pilot; a later iteration can add a protected invite workflow.
- The monthly report currently exports up to the most recent 500 sessions returned to the admin dashboard. Increase pagination before a longer-term rollout.
- For production use, add database backups/exports, audit logs for admin edits, rate limiting, device testing, privacy notice/consent and a documented attendance correction policy.

## Privacy and security

Collect only a one-time location at punch time. Tell employees what location is collected and why. Do not use the app for continuous tracking. RLS is enabled on all exposed tables. The frontend uses only the public/publishable key; the secret/service-role key must remain server-side. See Supabase's RLS documentation before changing policies.
