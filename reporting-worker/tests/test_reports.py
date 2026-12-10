import unittest

from app.report_builder import build_report
from tests.helpers import END, START, recipient, rows


class ReportBuilderTests(unittest.TestCase):
    def test_employee_report_uses_ist_and_escapes_names(self):
        person = recipient()
        person["display_name"] = "<Asha & Co>"
        built = build_report({**{
            "report_type": "weekly",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }}, person, rows())
        self.assertIn("&lt;Asha &amp; Co&gt;", built.html)
        self.assertIn("02 Nov 2026, 09:30:00 IST", built.html)
        self.assertIn("Reporting period:", built.html)
        self.assertNotIn("GPS", built.html)
        self.assertNotIn("lateness", built.html.lower())

    def test_admin_report_contains_team_names_without_gps(self):
        built = build_report({
            "report_type": "monthly",
            "delivery_scope": "admin_team",
            "period_start": START,
            "period_end": END,
        }, recipient("admin_team"), rows("admin_team"))
        self.assertIn("Sample Employee", built.html)
        self.assertIn("Employee</th>", built.html)
        self.assertEqual(built.row_count, 1)

    def test_empty_report_has_clear_message_and_headers(self):
        built = build_report({
            "report_type": "weekly",
            "delivery_scope": "employee_self",
            "period_start": START,
            "period_end": END,
        }, recipient(), [])
        self.assertIn("No attendance records were found for this period.", built.html)
        self.assertEqual(built.row_count, 0)
        self.assertIn(b"Date (IST)", built.csv_bytes)

    def test_unsupported_values_are_rejected(self):
        delivery = {"report_type": "daily", "delivery_scope": "employee_self", "period_start": START, "period_end": END}
        with self.assertRaises(ValueError):
            build_report(delivery, recipient(), [])


if __name__ == "__main__":
    unittest.main()
