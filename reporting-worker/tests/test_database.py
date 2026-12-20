import unittest

from app.config import Settings
from app.database import Database
from app.exceptions import ConfigurationError
from tests.helpers import END, START, delivery, recipient, rows, settings


class FakeCursor:
    def __init__(self, connection):
        self.connection = connection
        self.row = None
        self.all_rows = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, query, params=()):
        self.connection.queries.append((query, params))
        result = self.connection.results.pop(0) if self.connection.results else None
        if isinstance(result, list):
            self.all_rows = result
        else:
            self.row = result

    def fetchone(self):
        return self.row

    def fetchall(self):
        return self.all_rows


class FakeConnection:
    def __init__(self, results=None):
        self.results = list(results or [])
        self.queries = []
        self.statements = []
        self.closed = False

    def cursor(self):
        return FakeCursor(self)

    def execute(self, query):
        self.statements.append(query)

    def close(self):
        self.closed = True


class DatabaseAdapterTests(unittest.TestCase):
    def test_calls_only_approved_functions_and_parameterizes_arguments(self):
        claim = delivery()
        conn = FakeConnection([claim, recipient(), rows()])
        database = Database(conn)
        self.assertEqual(database.claim_next_delivery(300), claim)
        database.validate_claimed_recipient(claim["claimed_delivery_id"], claim["claim_token"])
        result = database.fetch_claimed_rows(claim["claimed_delivery_id"], claim["claim_token"], "employee_self")
        self.assertEqual(result, rows())
        self.assertEqual(conn.queries[0], ("select * from reporting_private.claim_next_delivery(%s)", (300,)))
        self.assertEqual(conn.queries[1][1], (claim["claimed_delivery_id"], claim["claim_token"]))
        self.assertEqual(conn.queries[2][0], "select * from reporting_private.fetch_claimed_employee_rows(%s, %s)")
        self.assertNotIn("attendance_sessions", " ".join(query for query, _ in conn.queries))

    def test_admin_scope_uses_only_admin_report_function(self):
        claim = delivery("admin_team")
        conn = FakeConnection([rows("admin_team")])
        database = Database(conn)
        database.fetch_claimed_rows(claim["claimed_delivery_id"], claim["claim_token"], "admin_team")
        self.assertEqual(conn.queries[0][0], "select * from reporting_private.fetch_claimed_admin_rows(%s, %s)")
        with self.assertRaises(ValueError):
            database.fetch_claimed_rows("caller-chosen-id", "caller-chosen-token", "other")

    def test_record_delivery_result_uses_enum_cast_and_bound_values(self):
        conn = FakeConnection([{"delivery_status": "sent"}])
        database = Database(conn)
        result = database.record_delivery_result("id", "token", "accepted", smtp_status_code=250)
        self.assertEqual(result, "sent")
        query, params = conn.queries[0]
        self.assertIn("record_delivery_result(%s, %s, %s::reporting_private.smtp_result, %s, %s, %s)", query)
        self.assertEqual(params, ("id", "token", "accepted", None, None, 250))

    def test_reconcile_attempt_guard_result_release_and_recovery_signatures(self):
        conn = FakeConnection([
            {"periods_reconciled": 1, "delivery_rows_touched": 2},
            {"to_email": "employee@example.invalid", "message_id": "<id@office-attendance.local>", "attempt_number": 1},
            {"released": True},
            {"recovered": 1},
        ])
        database = Database(conn)
        self.assertEqual(database.reconcile_due_periods()["periods_reconciled"], 1)
        self.assertEqual(database.begin_smtp_attempt("delivery", "claim" )["attempt_number"], 1)
        self.assertTrue(database.release_smtp_guard("delivery", "claim"))
        self.assertEqual(database.recover_expired_claims(), 1)
        self.assertEqual(
            [query for query, _ in conn.queries],
            [
                "select * from reporting_private.reconcile_due_periods()",
                "select * from reporting_private.begin_smtp_attempt(%s, %s)",
                "select reporting_private.release_smtp_guard(%s, %s) as released",
                "select reporting_private.recover_expired_claims() as recovered",
            ],
        )

    def test_preview_rolls_back_claim_and_uses_a_short_transaction(self):
        claim = delivery()
        conn = FakeConnection([claim, recipient(), rows()])
        database = Database(conn)
        preview = database.preview_next_delivery(300)
        self.assertEqual(preview["rows"], rows())
        self.assertEqual(conn.statements, ["begin", "rollback"])

    def test_connect_enforces_configured_tls_and_autocommit(self):
        seen = {}
        connection = FakeConnection([{"session_user": "report_worker"}])

        def connector(dsn, **kwargs):
            seen["dsn"] = dsn
            seen.update(kwargs)
            return connection

        config = settings(database_sslmode="verify-full", database_sslrootcert="C:/ca.pem")
        database = Database.connect(config, connector=connector)
        self.assertEqual(seen["sslmode"], "verify-full")
        self.assertEqual(seen["sslrootcert"], "C:/ca.pem")
        self.assertTrue(seen["autocommit"])
        self.assertEqual(seen["connect_timeout"], 5)
        self.assertEqual(connection.queries, [("select session_user::text as session_user", ())])
        database.close()

    def test_connect_rejects_unexpected_session_user_and_closes_connection(self):
        connection = FakeConnection([{"session_user": "postgres"}])

        with self.assertRaises(ConnectionError):
            Database.connect(settings(database_sslmode="verify-full"), connector=lambda *_args, **_kwargs: connection)

        self.assertTrue(connection.closed)

    def test_config_rejects_non_worker_identity_and_unverified_remote_tls(self):
        base = {
            "REPORT_DATABASE_URL": "postgresql://report_worker.irsmmxgwzvoxlsmolhjk:placeholder@aws-1-ap-south-1.pooler.supabase.com:5432/postgres",
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_ENVIRONMENT": "staging",
            "REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk",
            "REPORT_DATABASE_SSLROOTCERT": __file__,
        }
        settings_from_env = Settings.from_env(environ=base)
        self.assertEqual(settings_from_env.database_sslmode, "verify-full")
        self.assertEqual(settings_from_env.expected_project_ref, "irsmmxgwzvoxlsmolhjk")
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ={**base, "REPORT_DATABASE_URL": "postgresql://postgres:placeholder@db.example.invalid/postgres"})
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ={**base, "REPORT_DATABASE_SSLMODE": "disable"})
        with self.assertRaises(ConfigurationError):
            Settings.from_env(environ={**base, "REPORT_DATABASE_URL": base["REPORT_DATABASE_URL"] + "?user=postgres"})

    def test_remote_target_requires_exact_staging_ref_and_matching_host(self):
        base = {
            "REPORT_DATABASE_URL": "postgresql://report_worker.irsmmxgwzvoxlsmolhjk:placeholder@aws-1-ap-south-1.pooler.supabase.com:5432/postgres",
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_ENVIRONMENT": "staging",
            "REPORT_DATABASE_SSLROOTCERT": __file__,
        }
        cases = [
            {},
            {"REPORT_EXPECTED_PROJECT_REF": "hvncsmosxmyrnrwrouao"},
            {"REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk", "REPORT_DATABASE_URL": "not-a-database-url"},
            {"REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk", "REPORT_DATABASE_URL": "postgresql://report_worker:placeholder@db.irsmmxgwzvoxlsmolhjk.supabase.co:invalid/postgres"},
            {"REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk", "REPORT_DATABASE_URL": "postgresql://report_worker.irsmmxgwzvoxlsmolhjk:placeholder@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres"},
            {"REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk", "REPORT_DATABASE_URL": "postgresql://report_worker:placeholder@pooler.supabase.com:6543/postgres"},
        ]
        for override in cases:
            with self.subTest(override=tuple(sorted(override))):
                with self.assertRaises(ConfigurationError):
                    Settings.from_env(environ={**base, **override})

    def test_staging_and_production_targets_are_explicit_and_isolated(self):
        targets = {
            "staging": ("irsmmxgwzvoxlsmolhjk", "aws-1-ap-south-1.pooler.supabase.com"),
            "production": ("hvncsmosxmyrnrwrouao", "aws-1-ap-southeast-2.pooler.supabase.com"),
        }
        other_targets = {"staging": targets["production"], "production": targets["staging"]}
        for environment, (project_ref, host) in targets.items():
            other_ref, other_host = other_targets[environment]
            with self.subTest(environment=environment):
                valid = {
                    "REPORT_ENVIRONMENT": environment,
                    "REPORT_EXPECTED_PROJECT_REF": project_ref,
                    "REPORT_DATABASE_URL": f"postgresql://report_worker.{project_ref}:placeholder@{host}:5432/postgres",
                    "REPORT_DATABASE_SSLMODE": "verify-full",
                    "REPORT_DATABASE_SSLROOTCERT": __file__,
                }
                self.assertEqual(Settings.from_env(environ=valid).environment, environment)
                wrongs = [
                    {"REPORT_EXPECTED_PROJECT_REF": other_ref},
                    {"REPORT_DATABASE_URL": f"postgresql://report_worker.{project_ref}:placeholder@{other_host}:5432/postgres"},
                    {"REPORT_DATABASE_URL": f"postgresql://report_worker:placeholder@{host}:5432/postgres"},
                    {"REPORT_DATABASE_URL": f"postgresql://report_worker.{project_ref}:placeholder@{host}:5432/other"},
                    {"REPORT_DATABASE_SSLMODE": "require"},
                    {"REPORT_DATABASE_SSLROOTCERT": "relative-ca.pem"},
                ]
                for override in wrongs:
                    with self.subTest(override=override), self.assertRaises(ConfigurationError):
                        Settings.from_env(environ={**valid, **override})

    def test_invalid_target_is_rejected_before_connector_runs(self):
        called = False

        def connector(*_args, **_kwargs):
            nonlocal called
            called = True
            raise AssertionError("connector must not run for an invalid target")

        with self.assertRaises(ConfigurationError):
            Settings.from_env(send=True, environ={
                "REPORT_DATABASE_URL": "postgresql://report_worker.hvncsmosxmyrnrwrouao:placeholder@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres",
                "REPORT_DATABASE_SSLMODE": "verify-full",
                "REPORT_ENVIRONMENT": "staging",
                "REPORT_EXPECTED_PROJECT_REF": "irsmmxgwzvoxlsmolhjk",
                "REPORT_DATABASE_SSLROOTCERT": __file__,
                "REPORT_SMTP_USERNAME": "sender@example.invalid",
                "REPORT_SMTP_PASSWORD": "test-only-value",
                "REPORT_SMTP_FROM": "sender@example.invalid",
            })
        self.assertFalse(called)

    def test_send_config_rejects_sender_mismatch_and_secret_values_are_not_in_repr(self):
        env = {
            "REPORT_DATABASE_URL": "postgresql://report_worker:local-placeholder@127.0.0.1:54322/postgres",
            "REPORT_SMTP_USERNAME": "service@example.invalid",
            "REPORT_SMTP_PASSWORD": "test-password-not-for-output",
            "REPORT_SMTP_FROM": "different@example.invalid",
        }
        with self.assertRaises(ConfigurationError):
            Settings.from_env(send=True, environ=env)
        safe = Settings.from_env(send=True, environ={**env, "REPORT_SMTP_FROM": "service@example.invalid"})
        self.assertNotIn("test-password-not-for-output", repr(safe))
        self.assertNotIn("local-placeholder", repr(safe))


if __name__ == "__main__":
    unittest.main()
