"""Run the real worker against a local DB fixture; SMTP is captured and never sent."""
import csv
from io import StringIO
import logging
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings
from app.database import Database
from app.worker import ReportingWorker


ACTIVE = "phase4i2-test-active@example.invalid"
INACTIVE = "phase4i2-test-inactive@example.invalid"
APPROVED = "phase4i2-test-approved@example.invalid"
ADMIN = "phase4i2-test-admin@example.invalid"
NON_DESIGNATED = "phase4i2-test-other-admin@example.invalid"
ALLOWED = {ACTIVE, APPROVED, ADMIN}


class RecordingSMTP:
    def __init__(self):
        self.messages = []

    def send(self, recipient, message_id, report):
        if recipient not in ALLOWED:
            raise AssertionError("worker attempted delivery to an ineligible synthetic recipient")
        if not re.fullmatch(r"<[0-9a-f-]{36}@office-attendance\.local>", message_id):
            raise AssertionError("worker returned an unexpected message id")
        self.messages.append((recipient, message_id, report))
        return {"accepted": True, "smtp_status_code": 250}


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def main():
    settings = Settings.from_env(send=False, environ=os.environ)
    database = Database.connect(settings)
    smtp = RecordingSMTP()
    logger = logging.getLogger("local_e2e")
    logger.addHandler(logging.NullHandler())
    try:
        with database.connection.cursor() as cursor:
            cursor.execute("select current_user")
            check(cursor.fetchone()["current_user"] == "report_worker", "worker did not connect as report_worker")
            for sql in (
                "select count(*) from public.profiles",
                "select count(*) from public.attendance_sessions",
                "select count(*) from reporting_private.report_deliveries",
                "select reporting_private.enqueue_period('weekly','2026-11-30','2026-12-07')",
            ):
                try:
                    cursor.execute(sql)
                except Exception as exc:
                    if getattr(exc, "sqlstate", None) != "42501":
                        raise
                else:
                    raise AssertionError("worker unexpectedly bypassed restricted reporting functions")

        worker = ReportingWorker(settings, database, smtp_client=smtp, logger=logger, job_name="phase4h-local")
        code = worker.send()
        check(code == 0, "real worker run did not complete successfully")
        check(len(smtp.messages) >= 18, f"expected the fixed fixture reports plus current due periods, got {len(smtp.messages)}")
        check({recipient for recipient, _, _ in smtp.messages} == ALLOWED, "recipient set did not match synthetic eligibility")
        check(len({message_id for _, message_id, _ in smtp.messages}) == len(smtp.messages), "message ids were not unique per delivery")

        def find(recipient, report_type, filename):
            matches = [report for to, _, report in smtp.messages
                       if to == recipient and report.subject.startswith(report_type)
                       and report.filename == filename]
            check(len(matches) == 1, "expected exactly one report for synthetic recipient and period")
            return matches[0]

        month_name = "attendance-monthly-2026-11-01-to-2026-12-01.csv"
        active_month = find(ACTIVE, "Monthly", month_name)
        approved_month = find(APPROVED, "Monthly", month_name)
        admin_month = find(ADMIN, "Monthly", month_name)
        check(active_month.row_count == 3, "active employee monthly range should include exactly three November punches")
        check(approved_month.row_count == 1, "approved inactive employee should receive only their own November row")
        check(admin_month.row_count == 5, "designated admin monthly report should contain all five November punches")
        check("30 Nov 2026, 23:55:00 IST" in active_month.html, "month-end punch-in was not rendered in IST")
        check("01 Dec 2026, 00:15:00 IST" in active_month.html, "cross-month punch-out was not rendered")
        check("01 Dec 2026, 00:00:00 IST" not in active_month.html, "month-end boundary punch-in leaked into November")
        check("77.123456" not in admin_month.html and b"77.123456" not in admin_month.csv_bytes,
              "GPS coordinates appeared in a report")
        check("late" not in admin_month.html.lower() and "percentage" not in admin_month.html.lower(),
              "unrequested attendance calculations appeared")
        check("\t=Fake, &quot;Asha&quot; &amp; &lt;Ops&gt;" in active_month.html,
              "HTML special characters or Unicode synthetic employee name were not escaped")

        admin_rows = list(csv.reader(StringIO(admin_month.csv_bytes.decode("utf-8-sig"))))
        check(len(admin_rows) == 6 and len(admin_rows[0]) == 5, "admin CSV was not parseable or had an unexpected shape")
        check(admin_rows[1][0].startswith("'\t=Fake"), "CSV formula-like synthetic name was not neutralized")
        check("Inactive approved" in admin_month.html and "Inactive unapproved" in admin_month.html,
              "admin team report omitted synthetic team rows")

        open_week = find(ACTIVE, "Weekly", "attendance-weekly-2026-11-30-to-2026-12-07.csv")
        check("04 Dec 2026, 09:00:00 IST" in open_week.html and "Open" in open_week.html,
              "open synthetic session was not represented")
        open_rows = list(csv.reader(StringIO(open_week.csv_bytes.decode("utf-8-sig"))))
        open_record = next(row for row in open_rows if row[0] == "04 Dec 2026")
        check(open_record[2] == "" and open_record[3] == "Open", "open session received a fabricated punch-out")

        print(f"LOCAL_WORKER_E2E=PASS; role=report_worker; synthetic_deliveries={len(smtp.messages)}; eligible_recipient_classes=3; smtp=recording_fake; live_email=not_sent; monthly_active_rows=3; monthly_approved_inactive_rows=1; monthly_admin_rows=5; current_week_active_rows=3; boundary_and_open_session=PASS; csv_html_privacy=PASS")
    finally:
        database.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"LOCAL_WORKER_E2E=FAIL; error_type={type(exc).__name__}; detail_redacted", file=sys.stderr)
        raise SystemExit(1)
