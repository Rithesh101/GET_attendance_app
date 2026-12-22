import csv
from io import StringIO
import unittest

from app.csv_builder import build_csv
from tests.helpers import rows


class CsvBuilderTests(unittest.TestCase):
    def test_employee_csv_has_only_own_report_columns_and_ist_times(self):
        content = build_csv(rows(), report_scope="employee_self").decode("utf-8-sig")
        parsed = list(csv.reader(StringIO(content)))
        self.assertEqual(parsed[0], ["Date (IST)", "Punch In (IST)", "Punch Out (IST)", "Status"])
        self.assertEqual(parsed[1], ["02 Nov 2026", "2026-11-02 09:30:00 IST", "2026-11-02 17:30:00 IST", "Completed"])
        self.assertNotIn("GPS", content)

    def test_admin_csv_includes_employee_and_open_session(self):
        row = rows("admin_team")[0]
        row["punch_out_at"] = None
        parsed = list(csv.reader(StringIO(build_csv([row], report_scope="admin_team").decode("utf-8-sig"))))
        self.assertEqual(parsed[0][0], "Employee")
        self.assertEqual(parsed[1][0], "Sample Employee")
        self.assertEqual(parsed[1][-1], "Open")
        self.assertEqual(parsed[1][-2], "")

    def test_formula_injection_after_whitespace_and_controls_is_neutralized(self):
        row = rows("admin_team")[0]
        row["employee_name"] = " \t=HYPERLINK(\"https://example.invalid\")"
        content = build_csv([row], report_scope="admin_team").decode("utf-8-sig")
        parsed = list(csv.reader(StringIO(content)))
        self.assertEqual(parsed[1][0], "' \t=HYPERLINK(\"https://example.invalid\")")

    def test_unicode_whitespace_before_formula_is_neutralized(self):
        row = rows("admin_team")[0]
        row["employee_name"] = "\u00a0=1+1"
        parsed = list(csv.reader(StringIO(build_csv([row], report_scope="admin_team").decode("utf-8-sig"))))
        self.assertEqual(parsed[1][0], "'\u00a0=1+1")

    def test_gps_fields_are_never_exported(self):
        row = rows("admin_team")[0]
        row.update({"punch_in_lat": 55, "punch_in_lng": 44, "punch_out_lat": 33})
        content = build_csv([row], report_scope="admin_team").decode("utf-8-sig")
        self.assertNotIn("55", content)
        self.assertNotIn("punch_in_lat", content)

    def test_unknown_scope_is_rejected(self):
        with self.assertRaises(ValueError):
            build_csv([], report_scope="arbitrary")


if __name__ == "__main__":
    unittest.main()
