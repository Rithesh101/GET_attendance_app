from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest

from app.config import Settings
from app.exceptions import ConfigurationError
from app.worker import single_instance


ROOT = Path(__file__).resolve().parents[1]


class DeploymentTests(unittest.TestCase):
    def test_timer_utc_schedules_map_to_kolkata_0930(self):
        weekly = (ROOT / "deploy/systemd/office-attendance-reporting-weekly.timer").read_text()
        monthly = (ROOT / "deploy/systemd/office-attendance-reporting-monthly.timer").read_text()
        self.assertIn("OnCalendar=Mon *-*-* 04:00:00 UTC", weekly)
        self.assertIn("OnCalendar=*-*-01 04:00:00 UTC", monthly)
        self.assertIn("Persistent=true", weekly)
        self.assertIn("Persistent=true", monthly)
        utc = datetime(2026, 12, 7, 4, tzinfo=timezone.utc)
        self.assertEqual((utc + timedelta(hours=5, minutes=30)).strftime("%H:%M"), "09:30")

    def test_service_dependencies_credentials_and_security(self):
        unit = (ROOT / "deploy/systemd/office-attendance-reporting.service").read_text()
        for directive in (
            "After=network-online.target", "Wants=network-online.target", "User=office-report",
            "LoadCredential=database-url:", "LoadCredential=smtp-password:", "NoNewPrivileges=yes",
            "ProtectSystem=strict", "ProtectHome=yes", "PrivateTmp=yes", "TimeoutStartSec=22min",
            "KillSignal=SIGTERM", "RuntimeDirectory=office-attendance-reporting",
        ):
            self.assertIn(directive, unit)

    def test_database_sql_keeps_30_day_limit_and_unique_period(self):
        sql = (ROOT / "../supabase/migrations/20261208010400_reporting_claim_and_query_functions.sql").read_text()
        ledger = (ROOT / "../supabase/migrations/20261208010300_delivery_ledger.sql").read_text()
        self.assertIn("v_scheduled + interval '30 days'", sql)
        self.assertIn("historical_period_authorizations", sql)
        self.assertIn("unique_delivery_period unique", ledger)
        self.assertIn("idempotency_key text not null unique", ledger)

    def test_os_lock_rejects_second_instance(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "worker.lock")
            with single_instance(path):
                with self.assertRaises(RuntimeError):
                    with single_instance(path):
                        pass

    def test_systemd_credential_files_load_without_secret_in_repr(self):
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / "database-url"
            smtp = Path(directory) / "smtp-password"
            db.write_text("postgresql://report_worker:private@db.irsmmxgwzvoxlsmolhjk.supabase.co:5432/postgres\n")
            smtp.write_text("private-smtp-password\n")
            values = {
                "REPORT_DATABASE_URL_FILE": str(db),
                "REPORT_SMTP_PASSWORD_FILE": str(smtp),
                "REPORT_SMTP_USERNAME": "sender@example.invalid",
                "REPORT_SMTP_FROM": "sender@example.invalid",
                "REPORT_DATABASE_SSLMODE": "verify-full",
                "REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk",
                "REPORT_ENVIRONMENT": "staging",
                "REPORT_DELIVERY_LEASE_SECONDS": "1800",
                "REPORT_MAX_RUNTIME_SECONDS": "1200",
            }
            loaded = Settings.from_env(send=True, environ=values)
            self.assertEqual(loaded.database_url, db.read_text().strip())
            self.assertEqual(loaded.smtp_password, smtp.read_text().strip())
            self.assertNotIn("private", repr(loaded))
            with self.assertRaises(ConfigurationError):
                Settings.from_env(send=True, environ={**values, "REPORT_SMTP_PASSWORD": "private"})


if __name__ == "__main__":
    unittest.main()
