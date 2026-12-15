import unittest

from app.report_builder import build_report
from tests.helpers import END, START, recipient, rows


class ReportBuilderTests(unittest.TestCase):
    def test_employee_report_uses_ist_and_escapes_names(self):
        person = recipient()
        person["display_name"] = "<Asha & Co>"
        built = build_report({
            "report_type": "weekly",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }, person, rows())
        self.assertIn("&lt;Asha &amp; Co&gt;", built.html)
        self.assertIn("02 Nov 2026, 09:30:00 IST", built.html)
        self.assertIn("Reporting period:", built.html)
        self.assertIn("Attendance entries", built.html)
        self.assertIn("Completed sessions", built.html)
        self.assertIn("Open sessions", built.html)
        self.assertIn("Attendance entries: 1", built.text)
        self.assertIn("Completed sessions: 1", built.text)
        self.assertIn("Open sessions: 0", built.text)
        self.assertIn("This report contains only your own attendance records.", built.html)
        self.assertNotIn("GPS", built.html)
        self.assertNotIn("lateness", built.html.lower())
        self.assertNotIn("attendance rate", built.html.lower())
        self.assertNotIn("working hours", built.html.lower())

    def test_admin_report_contains_team_names_and_employee_count(self):
        built = build_report({
            "report_type": "monthly",
            "delivery_scope": "admin_team",
            "period_start": START,
            "period_end": END,
        }, recipient("admin_team"), rows("admin_team"))
        self.assertIn("Sample Employee", built.html)
        self.assertIn("Employee</th>", built.html)
        self.assertIn("Employees represented", built.html)
        self.assertIn("Team-wide attendance summary for the designated administrator.", built.html)
        self.assertEqual(built.row_count, 1)

    def test_open_session_is_counted_without_inventing_punch_out(self):
        open_row = rows()[0]
        open_row["punch_out_at"] = None
        built = build_report({
            "report_type": "weekly",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }, recipient(), [open_row])
        self.assertIn("Open sessions", built.html)
        self.assertIn(">1</div>", built.html)
        self.assertIn(">0</div>", built.html)
        self.assertIn("Open</span>", built.html)
        self.assertIn("Open sessions: 1", built.text)
        self.assertIn("—", built.html)

    def test_empty_report_has_clear_message_and_zero_summary(self):
        built = build_report({
            "report_type": "weekly",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }, recipient(), [])
        self.assertIn("No attendance records were found for this period.", built.html)
        self.assertIn("Attendance entries: 0", built.text)
        self.assertIn("Completed sessions: 0", built.text)
        self.assertIn("Open sessions: 0", built.text)
        self.assertEqual(built.row_count, 0)
        self.assertIn(b"Date (IST)", built.csv_bytes)

    def test_unsupported_values_are_rejected(self):
        delivery = {
            "report_type": "daily",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }
        with self.assertRaises(ValueError):
            build_report(delivery, recipient(), [])


if __name__ == "__main__":
    unittest.main()
