from dataclasses import dataclass
from datetime import datetime, timedelta
from html import escape

from .csv_builder import build_csv
from .timezones import IST


@dataclass(frozen=True)
class BuiltReport:
    subject: str
    html: str
    text: str
    csv_bytes: bytes
    filename: str
    row_count: int


def _local_datetime(value):
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ValueError("Reporting period values must be timezone-aware timestamps")
    return value.astimezone(IST)


def _period_label(start, end):
    local_start = _local_datetime(start).date()
    local_end = (_local_datetime(end) - timedelta(days=1)).date()
    return f"{local_start:%d %b %Y} – {local_end:%d %b %Y} (IST)"


def build_report(delivery, recipient, rows):
    report_type = str(delivery["report_type"]).lower()
    scope = str(delivery["delivery_scope"]).lower()
    if report_type not in {"weekly", "monthly"}:
        raise ValueError("Unsupported reporting period type")
    if scope not in {"employee_self", "admin_team"}:
        raise ValueError("Unsupported delivery scope")

    period = _period_label(delivery["period_start"], delivery["period_end"])
    title = f"{report_type.title()} attendance report"
    is_admin = scope == "admin_team"
    employee_name = recipient.get("display_name") or "Employee"
    if not is_admin:
        title = f"{employee_name} — {title}"

    headers = (["Employee", "Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"]
               if is_admin else ["Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"])
    table_head = "".join(f"<th scope=\"col\">{escape(header)}</th>" for header in headers)
    body_rows = []
    for row in rows:
        punch_in = row["punch_in_at"]
        if not isinstance(punch_in, datetime) or punch_in.tzinfo is None:
            raise ValueError("Attendance rows require timezone-aware punch-in timestamps")
        values = [
            punch_in.astimezone(IST).strftime("%d %b %Y"),
            punch_in.astimezone(IST).strftime("%d %b %Y, %H:%M:%S IST"),
            (_local_datetime(row["punch_out_at"]).strftime("%d %b %Y, %H:%M:%S IST")
             if row.get("punch_out_at") is not None else "—"),
            "Completed" if row.get("punch_out_at") is not None else "Open",
        ]
        if is_admin:
            values.insert(0, row.get("employee_name") or "Unknown employee")
        body_rows.append("<tr>" + "".join(f"<td>{escape(str(value))}</td>" for value in values) + "</tr>")

    if body_rows:
        table_content = "".join(body_rows)
    else:
        colspan = len(headers)
        table_content = f"<tr><td colspan=\"{colspan}\" class=\"empty\">No attendance records were found for this period.</td></tr>"

    employee_intro = (f"<p><strong>Employee:</strong> {escape(employee_name)}</p>" if not is_admin else "")
    html_body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{{font-family:Arial,sans-serif;color:#18302b;line-height:1.5}}.card{{max-width:900px;margin:auto;padding:24px;background:#f5f8f6}}h1{{font-size:22px}}table{{width:100%;border-collapse:collapse;background:#fff}}th,td{{padding:10px;border:1px solid #d8e2dd;text-align:left}}th{{background:#eaf2ee}}.empty{{text-align:center;padding:24px;color:#52635d}}</style>
</head><body><main class="card"><h1>{escape(title)}</h1>
<p><strong>Reporting period:</strong> {escape(period)}</p>{employee_intro}
<p>This report contains attendance entries only. Timestamps use Asia/Kolkata.</p>
<table><thead><tr>{table_head}</tr></thead><tbody>{table_content}</tbody></table>
<p>The CSV attachment contains the same authorized attendance rows.</p></main></body></html>"""
    text_body = f"{title}\nReporting period: {period}\nAttendance entries: {len(rows)}. See the CSV attachment."
    csv_bytes = build_csv(rows, report_scope=scope)
    start_date = _local_datetime(delivery["period_start"]).date().isoformat()
    end_date = _local_datetime(delivery["period_end"]).date().isoformat()
    filename = f"attendance-{report_type}-{start_date}-to-{end_date}.csv"
    subject = f"{report_type.title()} attendance report — {period}"
    return BuiltReport(subject, html_body, text_body, csv_bytes, filename, len(rows))
