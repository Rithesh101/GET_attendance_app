import csv
from datetime import datetime
from io import StringIO
import re
from .timezones import IST
FORMULA_PREFIX = re.compile(r"^[\s\x00-\x1f\x7f]*[=+\-@]")


def format_timestamp(value):
    if value is None:
        return ""
    if not isinstance(value, datetime):
        raise TypeError("Attendance timestamps must be datetime values")
    if value.tzinfo is None:
        raise ValueError("Attendance timestamps must include a timezone")
    return value.astimezone(IST).strftime("%Y-%m-%d %H:%M:%S IST")


def _safe_cell(value):
    text = "" if value is None else str(value)
    if FORMULA_PREFIX.match(text):
        text = "'" + text
    return text


def build_csv(rows, *, report_scope):
    if report_scope == "employee_self":
        headers = ["Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"]
    elif report_scope == "admin_team":
        headers = ["Employee", "Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"]
    else:
        raise ValueError("Unsupported report scope")

    output = StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(headers)
    for row in rows:
        punch_in = row["punch_in_at"]
        if not isinstance(punch_in, datetime) or punch_in.tzinfo is None:
            raise ValueError("Attendance rows require timezone-aware punch-in timestamps")
        values = [
            punch_in.astimezone(IST).strftime("%d %b %Y"),
            format_timestamp(punch_in),
            format_timestamp(row.get("punch_out_at")),
            "Completed" if row.get("punch_out_at") is not None else "Open",
        ]
        if report_scope == "admin_team":
            values.insert(0, row.get("employee_name") or "Unknown employee")
        writer.writerow([_safe_cell(value) for value in values])
    return output.getvalue().encode("utf-8-sig")
