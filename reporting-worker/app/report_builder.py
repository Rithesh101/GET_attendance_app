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


def _metric_card(label, value, caption, width):
    return (
        f'<td width="{width}%" valign="top" style="padding:5px;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" '
        'style="background:#f5f8fc;border:1px solid #e5ebf2;border-radius:10px;">'
        '<tr><td style="padding:13px 14px 12px;">'
        f'<div style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;'
        f'font-weight:600;color:#66758a;">{escape(label)}</div>'
        f'<div style="font-family:Arial,sans-serif;font-size:25px;line-height:32px;'
        f'font-weight:700;color:#17243a;padding-top:3px;">{value}</div>'
        f'<div style="font-family:Arial,sans-serif;font-size:10px;line-height:15px;'
        f'color:#8290a2;padding-top:2px;">{escape(caption)}</div>'
        '</td></tr></table></td>'
    )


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

    completed_count = sum(1 for row in rows if row.get("punch_out_at") is not None)
    open_count = len(rows) - completed_count
    employee_count = len({
        str(row.get("employee_profile_id") or row.get("employee_name") or "")
        for row in rows
        if row.get("employee_profile_id") or row.get("employee_name")
    })

    headers = (["Employee", "Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"]
               if is_admin else ["Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"])
    header_html = "".join(
        f'<th scope="col" align="left" style="padding:11px 12px;background:#f2f5f9;'
        f'border-bottom:1px solid #e3e9f0;font-family:Arial,sans-serif;font-size:10px;'
        f'line-height:14px;letter-spacing:.5px;text-transform:uppercase;color:#66758a;">'
        f'{escape(header)}</th>'
        for header in headers
    )

    body_rows = []
    for index, row in enumerate(rows):
        punch_in = row["punch_in_at"]
        if not isinstance(punch_in, datetime) or punch_in.tzinfo is None:
            raise ValueError("Attendance rows require timezone-aware punch-in timestamps")
        local_punch_in = punch_in.astimezone(IST)
        values = [
            local_punch_in.strftime("%d %b %Y"),
            local_punch_in.strftime("%d %b %Y, %H:%M:%S IST"),
            (_local_datetime(row["punch_out_at"]).strftime("%d %b %Y, %H:%M:%S IST")
             if row.get("punch_out_at") is not None else "—"),
        ]
        if is_admin:
            values.insert(0, row.get("employee_name") or "Unknown employee")
        status = "Completed" if row.get("punch_out_at") is not None else "Open"
        cells = "".join(
            f'<td valign="top" style="padding:12px;border-bottom:1px solid #edf1f5;'
            f'font-family:Arial,sans-serif;font-size:12px;line-height:18px;color:#344258;'
            f'background:{"#ffffff" if index % 2 == 0 else "#fbfcfe"};">{escape(str(value))}</td>'
            for value in values
        )
        status_color = "#087e62" if status == "Completed" else "#a66a12"
        status_bg = "#e8f6f1" if status == "Completed" else "#fff4df"
        status_cell = (
            f'<td valign="top" style="padding:12px;border-bottom:1px solid #edf1f5;'
            f'background:{"#ffffff" if index % 2 == 0 else "#fbfcfe"};">'
            f'<span style="display:inline-block;padding:4px 8px;border-radius:20px;'
            f'font-family:Arial,sans-serif;font-size:10px;line-height:14px;font-weight:700;'
            f'color:{status_color};background:{status_bg};">{status}</span></td>'
        )
        body_rows.append(f"<tr>{cells}{status_cell}</tr>")

    if body_rows:
        table_content = "".join(body_rows)
    else:
        colspan = len(headers)
        table_content = (
            f'<tr><td colspan="{colspan}" align="center" style="padding:28px 16px;'
            'font-family:Arial,sans-serif;font-size:12px;line-height:19px;color:#718096;'
            'background:#ffffff;">No attendance records were found for this period.</td></tr>'
        )

    metric_cells = [
        _metric_card("Attendance entries", len(rows), "Records in this period", 25 if is_admin else 33),
        _metric_card("Completed sessions", completed_count, "Punch-in and punch-out recorded", 25 if is_admin else 33),
        _metric_card("Open sessions", open_count, "Punch-out not recorded", 25 if is_admin else 34),
    ]
    if is_admin:
        metric_cells.insert(
            1, _metric_card("Employees represented", employee_count, "Employees with attendance entries", 25)
        )
    metric_row = "".join(metric_cells)
    employee_intro = (
        f'<tr><td style="padding:0 28px 18px;font-family:Arial,sans-serif;font-size:12px;'
        f'line-height:18px;color:#526176;">Prepared for <strong style="color:#26364d;">'
        f'{escape(employee_name)}</strong></td></tr>'
        if not is_admin else ""
    )
    audience_note = (
        "Team-wide attendance summary for the designated administrator."
        if is_admin else
        "This report contains only your own attendance records."
    )
    intro = (
        "All timestamps are shown in Asia/Kolkata (IST). "
        "Completed means both punch-in and punch-out are recorded; Open means punch-out is not recorded."
    )

    html_body = f"""<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f4f8;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1f4f8;">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="680" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:680px;background:#ffffff;border:1px solid #e5eaf0;border-radius:14px;overflow:hidden;">
<tr><td style="padding:22px 28px;background:#111b2d;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr><td style="font-family:Arial,sans-serif;font-size:11px;line-height:16px;font-weight:700;letter-spacing:1.3px;color:#77d6b6;">OFFICE ATTENDANCE</td></tr>
<tr><td style="padding-top:7px;font-family:Arial,sans-serif;font-size:22px;line-height:29px;font-weight:700;color:#ffffff;">{escape(report_type.title())} report</td></tr>
<tr><td style="padding-top:5px;font-family:Arial,sans-serif;font-size:12px;line-height:18px;color:#c2ccda;">Reporting period: {escape(period)}</td></tr>
</table>
</td></tr>
{employee_intro}
<tr><td style="padding:22px 23px 8px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>{metric_row}</tr></table>
</td></tr>
<tr><td style="padding:16px 28px 10px;font-family:Arial,sans-serif;font-size:15px;line-height:21px;font-weight:700;color:#1c2b42;">Attendance details</td></tr>
<tr><td style="padding:0 23px 18px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e7ecf2;border-collapse:separate;border-spacing:0;border-radius:9px;overflow:hidden;">
<thead><tr>{header_html}</tr></thead><tbody>{table_content}</tbody>
</table>
</td></tr>
<tr><td style="padding:0 28px 20px;font-family:Arial,sans-serif;font-size:11px;line-height:18px;color:#718096;">{escape(audience_note)} {escape(intro)}</td></tr>
<tr><td style="padding:16px 28px;background:#f7f9fc;border-top:1px solid #e8edf3;font-family:Arial,sans-serif;font-size:10px;line-height:16px;color:#8793a3;">Automatically generated by Office Attendance. The attached CSV contains the same authorized attendance entries.</td></tr>
</table>
</td></tr></table>
</body></html>"""

    text_body = (
        f"{title}\nReporting period: {period}\n"
        f"Attendance entries: {len(rows)}\nCompleted sessions: {completed_count}\n"
        f"Open sessions: {open_count}\n{audience_note}\n{intro}\n"
        "See the CSV attachment for the attendance entries."
    )
    csv_bytes = build_csv(rows, report_scope=scope)
    start_date = _local_datetime(delivery["period_start"]).date().isoformat()
    end_date = _local_datetime(delivery["period_end"]).date().isoformat()
    filename = f"attendance-{report_type}-{start_date}-to-{end_date}.csv"
    subject = f"{report_type.title()} attendance report — {period}"
    return BuiltReport(subject, html_body, text_body, csv_bytes, filename, len(rows))
