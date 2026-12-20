# Demo data guide

## Start the isolated management demo

1. From the repository root, run `npm run dev`.
2. Open `http://localhost:5173/?demo=1` locally, or open the staging Pages URL with `?demo=1` after the staging build is deployed.
3. The page banner and CSV label say `DEMO DATA`. Click **Reset demo** to restore the deterministic seed and default dashboard layout.
4. Remove `?demo=1` to return to the normal application.

The preview is enabled only in Vite development mode or the dedicated Vite `staging` build mode. It is not enabled in the ordinary production build. It is selected before the authenticated `App` component mounts and creates no Supabase requests, user accounts, session records, or persisted demo records. Four fictional employees use `example.invalid`. The date span is 2026-11-13 to 2026-12-12 (30 consecutive dates), with deterministic seed 409.

The demo simulates a Monday-Friday schedule solely to show absence and non-working states. This is not configured organizational policy. No real report, ordinary employee dashboard, notification job, or real CSV export can select these records because demo records exist only in the demo module's in-memory dataset.

Controls include date range, employee selection, department, account status, widget visibility, widget ordering, chart type, reset and filtered CSV. Date chart/calendar clicks select the day and scroll to matching employee details. Widget visibility is stored locally in browser local storage; reset clears that preference.

## Demo cases

The seed generates varied punch-in/out times, completed and incomplete sessions, synthetic leave, scheduled days without records, and weekends marked as non-working. Durations are emitted only for sessions with both punches. Labels and exports remain explicitly synthetic.
