from pathlib import Path
import tempfile
import unittest

from app.config import Settings
from app.exceptions import ConfigurationError


PROJECT_REF = "irsmmxgwzvoxlsmolhjk"
REHEARSAL_PROJECT_REF = "fntvrfaqxmangctugzhi"
PRODUCTION_PROJECT_REF = "hvncsmosxmyrnrwrouao"
POOLER_HOST = "aws-1-ap-south-1.pooler.supabase.com"
REHEARSAL_POOLER_HOST = "aws-1-ap-southeast-2.pooler.supabase.com"


class DatabaseEndpointConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.ca_file = Path(self.temp_dir.name) / "supabase-ca.crt"
        self.ca_file.write_text("test CA fixture")
        self.base_env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_DATABASE_SSLROOTCERT": str(self.ca_file),
            "REPORT_EXPECTED_PROJECT_REF": PROJECT_REF,
        }

    def pooler_env(self, **overrides):
        env = {
            **self.base_env,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker.{PROJECT_REF}:test%40password"
                f"@{POOLER_HOST}:5432/postgres"
            ),
        }
        env.update(overrides)
        return env

    def test_accepts_approved_staging_session_pooler(self):
        settings = Settings.from_env(environ=self.pooler_env())
        self.assertEqual(settings.database_sslmode, "verify-full")
        self.assertEqual(settings.database_sslrootcert, str(self.ca_file))
        self.assertEqual(settings.expected_project_ref, PROJECT_REF)

    def test_rejects_pooler_username_without_project_qualifier(self):
        env = self.pooler_env(
            REPORT_DATABASE_URL=(
                f"postgresql://report_worker:test@{POOLER_HOST}:5432/postgres"
            )
        )
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_unapproved_remote_host(self):
        env = self.pooler_env(
            REPORT_DATABASE_URL=(
                f"postgresql://report_worker.{PROJECT_REF}:test@unapproved.example:5432/postgres"
            )
        )
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_pooler_without_explicit_ca(self):
        env = self.pooler_env()
        env.pop("REPORT_DATABASE_SSLROOTCERT")
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_missing_pooler_ca_file(self):
        env = self.pooler_env(
            REPORT_DATABASE_SSLROOTCERT=str(Path(self.temp_dir.name) / "missing.crt")
        )
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_non_verify_full_ssl_mode_for_pooler(self):
        env = self.pooler_env(REPORT_DATABASE_SSLMODE="require")
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_wrong_pooler_port(self):
        env = self.pooler_env(
            REPORT_DATABASE_URL=(
                f"postgresql://report_worker.{PROJECT_REF}:test@{POOLER_HOST}:6543/postgres"
            )
        )
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_accepts_approved_rehearsal_session_pooler(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_DATABASE_SSLROOTCERT": str(self.ca_file),
            "REPORT_EXPECTED_PROJECT_REF": REHEARSAL_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker.{REHEARSAL_PROJECT_REF}:test%40password"
                f"@{REHEARSAL_POOLER_HOST}:5432/postgres"
            ),
        }
        settings = Settings.from_env(environ=env)
        self.assertEqual(settings.expected_project_ref, REHEARSAL_PROJECT_REF)
        self.assertEqual(settings.database_sslmode, "verify-full")

    def test_rejects_rehearsal_pooler_with_staging_project_user(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_DATABASE_SSLROOTCERT": str(self.ca_file),
            "REPORT_EXPECTED_PROJECT_REF": REHEARSAL_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker.{PROJECT_REF}:test@{REHEARSAL_POOLER_HOST}:5432/postgres"
            ),
        }
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_accepts_pinned_rehearsal_direct_endpoint(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_EXPECTED_PROJECT_REF": REHEARSAL_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker:test@db.{REHEARSAL_PROJECT_REF}.supabase.co:5432/postgres"
            ),
        }
        settings = Settings.from_env(environ=env)
        self.assertEqual(settings.expected_project_ref, REHEARSAL_PROJECT_REF)
        self.assertEqual(settings.database_sslmode, "verify-full")

    def test_rejects_rehearsal_ref_with_staging_host(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_EXPECTED_PROJECT_REF": REHEARSAL_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker:test@db.{PROJECT_REF}.supabase.co:5432/postgres"
            ),
        }
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_rejects_rehearsal_on_staging_pooler_endpoint(self):
        env = self.pooler_env(REPORT_EXPECTED_PROJECT_REF=REHEARSAL_PROJECT_REF)
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)
    def test_accepts_existing_direct_staging_endpoint(self):
        env = {
            **self.base_env,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker:test@db.{PROJECT_REF}.supabase.co:5432/postgres"
            ),
        }
        settings = Settings.from_env(environ=env)
        self.assertEqual(settings.database_sslmode, "verify-full")


    def test_accepts_pinned_production_session_pooler(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_DATABASE_SSLROOTCERT": str(self.ca_file),
            "REPORT_EXPECTED_PROJECT_REF": PRODUCTION_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker.{PRODUCTION_PROJECT_REF}:test%40password"
                f"@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres"
            ),
        }
        settings = Settings.from_env(environ=env)
        self.assertEqual(settings.expected_project_ref, PRODUCTION_PROJECT_REF)
        self.assertEqual(settings.database_sslmode, "verify-full")

    def test_rejects_production_pooler_with_rehearsal_identity(self):
        env = {
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_DATABASE_SSLROOTCERT": str(self.ca_file),
            "REPORT_EXPECTED_PROJECT_REF": PRODUCTION_PROJECT_REF,
            "REPORT_DATABASE_URL": (
                f"postgresql://report_worker.{REHEARSAL_PROJECT_REF}:test@"
                "aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres"
            ),
        }
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ=env)

    def test_accepts_underscore_in_workspace_email_address(self):
        env = self.pooler_env(
            REPORT_SMTP_USERNAME="report_team@example.com",
            REPORT_SMTP_FROM="report_team@example.com",
        )
        Settings.from_env(send=True, environ={
            **env,
            "REPORT_SMTP_PASSWORD": "test-password",
        })


if __name__ == "__main__":
    unittest.main()
