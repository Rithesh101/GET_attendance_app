# Attendance analytics metric definitions

All date grouping uses `Asia/Kolkata`. The synthetic dashboard computes from its selected employee, department, account-status and date filters.

| Metric | Calculation |
| --- | --- |
| Employees | Number of selected employee profiles in the filtered dataset. |
| Punch-in sessions | Session records whose punch-in date falls in the selected range. |
| Completed sessions | Filtered sessions with a punch-out timestamp. |
| Incomplete sessions | Filtered sessions with a punch-in and no punch-out. They are excluded from duration averages. |
| Approved leave | Selected synthetic leave records in the selected date range. |
| Working-day absences | For each selected employee/date through the demo's end date, a weekday with no session, leave, or demo holiday. This depends on the illustrative demo calendar and is not a company determination. Future dates are excluded. |
| Pending exceptions | Count of explicit pending-review records. The demo currently has none, so it displays 0. |
| Average completed-session duration | Mean of `(punch_out_at - punch_in_at)` for completed sessions in the selected range. Displayed in hours. This is elapsed recorded session time, not contractual hours or productivity. |
| Daily attendance distribution | Per date, employee states derived from session, synthetic leave, illustrative non-working date, or no qualifying record. |
| Daily punch volumes | Count of punch-in and completed punch-out events grouped by punch timestamp date in Asia/Kolkata. |
| Daily duration | Mean completed-session elapsed duration grouped by punch-in date. Dates with no completed sessions are omitted. |
| Weekly average by employee | Mean duration of that employee's completed sessions whose punch-in falls in the Monday-starting week (Asia/Kolkata). |
| Monthly average by employee | Mean duration of that employee's completed sessions in the selected data month. |

The production schema currently provides profiles and punch sessions, but no work calendar, holidays, leave records, policy schedule, or exception table. The normal production dashboard therefore does not infer absence. A real absence rule requires employee active dates, assigned calendar, completed attendance window, qualifying session, approved leave, and holidays. Late/early classifications also require a configured schedule, grace period and policy; none are inferred here.
