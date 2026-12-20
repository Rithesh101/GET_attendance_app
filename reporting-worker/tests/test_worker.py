import io
import logging
import threading
import unittest
from contextlib import redirect_stderr
from unittest.mock import patch

from app.exceptions import SMTPAuthenticationFailure
from app.worker import ReportingWorker, main, parse_args
from tests.helpers import delivery, recipient, rows, settings


class FakeDatabase:
    def __init__(self, *, validation=None, claim=None, claim_error=None):
        self.claim = delivery() if claim is None else claim
        self.validation = recipient() if validation is None else validation
        self.claim_error = claim_error
        self.claimed = False
        self.calls = []
        self.recorded = []

    def reconcile_due_periods(self):
        self.calls.append("reconcile")
        return {"periods_reconciled": 1, "delivery_rows_touched": 1}

    def recover_expired_claims(self):
        self.calls.append("recover")
        return 0

    def preview_next_delivery(self, lease):
        self.calls.append(("preview", lease))
        if not self.validation["is_allowed"]:
            return {"claim": self.claim, "recipient": self.validation, "rows": []}
        return {"claim": self.claim, "recipient": self.validation, "rows": rows()}

    def claim_next_delivery(self, lease):
        self.calls.append(("claim", lease))
        if self.claim_error:
            raise self.claim_error
        if self.claimed:
            return None
        self.claimed = True
        return self.claim

    def validate_claimed_recipient(self, *_args):
        self.calls.append("validate")
        return self.validation

    def fetch_claimed_rows(self, *_args):
        self.calls.append("fetch")
        return rows(str(self.claim["delivery_scope"]))

    def begin_smtp_attempt(self, *_args):
        self.calls.append("begin")
        return {
            "to_email": "employee@example.invalid",
            "message_id": "<00000000-0000-4000-8000-000000000001@office-attendance.local>",
            "attempt_number": 1,
        }

    def record_delivery_result(self, *args, **kwargs):
        self.calls.append("record")
        self.recorded.append((args, kwargs))
        return "sent"

    def release_smtp_guard(self, *_args):
        self.calls.append("release")
        return True


class FakeSMTPClient:
    def __init__(self, error=None):
        self.error = error
        self.sent = []

    def send(self, *args):
        self.sent.append(args)
        if self.error:
            raise self.error
        return {"accepted": True, "smtp_status_code": 250}


class WorkerTests(unittest.TestCase):
    def test_invalid_target_stops_send_before_database_or_smtp_initialization(self):
        environment = {
            "REPORT_DATABASE_URL": "postgresql://report_worker:placeholder@db.production.supabase.co/postgres",
            "REPORT_DATABASE_SSLMODE": "verify-full",
            "REPORT_SMTP_USERNAME": "sender@example.invalid",
            "REPORT_SMTP_PASSWORD": "test-only-value",
            "REPORT_SMTP_FROM": "sender@example.invalid",
        }
        with patch.dict("os.environ", environment, clear=True), \
             patch("app.worker.Database.connect") as connect, \
             patch("app.worker.GmailSMTPClient") as smtp:
            self.assertEqual(main(["--send"]), 2)
            connect.assert_not_called()
            smtp.assert_not_called()

    def setUp(self):
        logger = logging.getLogger("reporting_worker")
        logger.handlers.clear()
        logger.addHandler(logging.NullHandler())
        logger.propagate = False
        logger.setLevel(logging.CRITICAL)

    def test_dry_run_renders_preview_without_smtp_or_committing_claim(self):
        database = FakeDatabase()
        smtp = FakeSMTPClient()
        worker = ReportingWorker(settings(), database, smtp_client=smtp)
        self.assertEqual(worker.dry_run(), 0)
        self.assertEqual(database.calls, ["reconcile", ("preview", 300)])
        self.assertEqual(smtp.sent, [])
        self.assertNotIn("begin", database.calls)
        self.assertNotIn("record", database.calls)

    def test_send_records_acceptance_and_releases_guard_on_same_database_adapter(self):
        database = FakeDatabase()
        smtp = FakeSMTPClient()
        worker = ReportingWorker(settings(), database, smtp_client=smtp)
        self.assertEqual(worker.send(), 0)
        self.assertEqual(smtp.sent[0][0], "employee@example.invalid")
        self.assertEqual(database.calls[:5], ["recover", "reconcile", ("claim", 300), "validate", "fetch"])
        self.assertIn("begin", database.calls)
        self.assertIn("record", database.calls)
        self.assertIn("release", database.calls)
        self.assertLess(database.calls.index("begin"), database.calls.index("record"))
        self.assertLess(database.calls.index("record"), database.calls.index("release"))
        self.assertEqual(database.recorded[0][0][2], "accepted")

    def test_suppressed_claim_is_never_sent(self):
        denied = {**recipient(), "is_allowed": False, "denial_code": "inactive_approval_missing_or_mismatched"}
        database = FakeDatabase(validation=denied)
        smtp = FakeSMTPClient()
        worker = ReportingWorker(settings(), database, smtp_client=smtp)
        self.assertEqual(worker.send(), 0)
        self.assertEqual(smtp.sent, [])
        self.assertNotIn("begin", database.calls)

    def test_shutdown_request_stops_before_claiming_another_delivery(self):
        database = FakeDatabase()
        stop = threading.Event()
        stop.set()
        worker = ReportingWorker(settings(), database, smtp_client=FakeSMTPClient(), stop_event=stop)
        self.assertEqual(worker.send(), 143)
        self.assertNotIn("claim", [call[0] if isinstance(call, tuple) else call for call in database.calls])

    def test_smtp_authentication_failure_records_retryable_and_halts(self):
        database = FakeDatabase()
        smtp = FakeSMTPClient(error=SMTPAuthenticationFailure())
        worker = ReportingWorker(settings(), database, smtp_client=smtp)
        self.assertEqual(worker.send(), 1)
        self.assertEqual(database.recorded[0][0][2], "retryable")
        self.assertEqual(database.recorded[0][1]["error_code"], "SMTP_AUTH")
        self.assertIn("release", database.calls)
        self.assertEqual(len([call for call in database.calls if isinstance(call, tuple) and call[0] == "claim"]), 1)

    def test_failure_logging_never_includes_connection_values_or_report_contents(self):
        secret_db = "do-not-log-database-secret"
        database = FakeDatabase(claim_error=RuntimeError(secret_db))
        output = io.StringIO()
        logger = logging.getLogger("report-worker-test-secret")
        logger.handlers.clear()
        logger.propagate = False
        logger.setLevel(logging.INFO)
        logger.addHandler(logging.StreamHandler(output))
        worker = ReportingWorker(settings(), database, smtp_client=FakeSMTPClient(), logger=logger)
        self.assertEqual(worker.send(), 1)
        self.assertNotIn(secret_db, output.getvalue())
        self.assertNotIn("test-password-do-not-log", output.getvalue())

    def test_command_line_has_only_explicit_modes(self):
        self.assertTrue(parse_args(["--dry-run"]).dry_run)
        self.assertTrue(parse_args(["--send"]).send)
        with redirect_stderr(io.StringIO()):
            for args in ([], ["--send", "--dry-run"], ["--recipient", "someone@example.invalid"]):
                with self.assertRaises(SystemExit):
                    parse_args(args)


if __name__ == "__main__":
    unittest.main()
