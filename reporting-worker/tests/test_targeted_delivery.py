import logging
import unittest

from app.worker import ReportingWorker, parse_args
from tests.helpers import delivery, recipient, rows, settings


class TargetedDatabase:
    def __init__(self, *, claim=None, validation=None):
        self.claim = delivery() if claim is None else claim
        self.validation = recipient() if validation is None else validation
        self.calls = []

    def claim_delivery_by_id(self, delivery_id, lease):
        self.calls.append(("claim_by_id", delivery_id, lease))
        return self.claim

    def preview_delivery_by_id(self, delivery_id, lease):
        self.calls.append(("preview_by_id", delivery_id, lease))
        if self.claim is None:
            return None
        return {"claim": self.claim, "recipient": self.validation, "rows": rows()}

    def validate_claimed_recipient(self, delivery_id, token):
        self.calls.append(("validate", delivery_id, token))
        return self.validation

    def fetch_claimed_rows(self, delivery_id, token, scope):
        self.calls.append(("fetch", delivery_id, token, scope))
        return rows(scope)

    def begin_smtp_attempt(self, delivery_id, token):
        self.calls.append(("begin", delivery_id, token))
        return {
            "to_email": "employee@example.invalid",
            "message_id": "<00000000-0000-4000-8000-000000000001@office-attendance.local>",
            "attempt_number": 1,
        }

    def record_delivery_result(self, *args, **kwargs):
        self.calls.append(("record", args, kwargs))
        return "sent"

    def release_smtp_guard(self, delivery_id, token):
        self.calls.append(("release", delivery_id, token))
        return True


class TargetedSMTP:
    def __init__(self):
        self.sent = []

    def send(self, *args):
        self.sent.append(args)
        return {"accepted": True, "smtp_status_code": 250}


class TargetedDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.logger = logging.getLogger("targeted_delivery_test")
        self.logger.handlers.clear()
        self.logger.addHandler(logging.NullHandler())
        self.logger.propagate = False
        self.logger.setLevel(logging.CRITICAL)

    def test_cli_accepts_only_explicit_targeted_modes_and_valid_uuid(self):
        target = "00000000-0000-4000-8000-000000000001"
        self.assertEqual(parse_args(["--preview-delivery-id", target]).preview_delivery_id, target)
        self.assertEqual(parse_args(["--send-delivery-id", target]).send_delivery_id, target)
        with self.assertRaises(SystemExit):
            parse_args(["--send-delivery-id", "not-a-uuid"])

    def test_preview_claims_only_target_and_does_not_reconcile_or_send(self):
        target = "00000000-0000-4000-8000-000000000001"
        database = TargetedDatabase()
        smtp = TargetedSMTP()
        worker = ReportingWorker(settings(), database, smtp_client=smtp, logger=self.logger)
        self.assertEqual(worker.preview_delivery(target), 0)
        self.assertEqual(database.calls, [("preview_by_id", target, 300)])
        self.assertEqual(smtp.sent, [])

    def test_send_claims_only_target_and_sends_one_recipient(self):
        target = "00000000-0000-4000-8000-000000000001"
        database = TargetedDatabase()
        smtp = TargetedSMTP()
        worker = ReportingWorker(settings(), database, smtp_client=smtp, logger=self.logger)
        self.assertEqual(worker.send_delivery(target), 0)
        self.assertEqual(database.calls[0], ("claim_by_id", target, 300))
        self.assertEqual(len(smtp.sent), 1)
        self.assertEqual(smtp.sent[0][0], "employee@example.invalid")
        self.assertNotIn("reconcile", database.calls)
        self.assertNotIn("recover", database.calls)
        self.assertFalse(any(isinstance(call, tuple) and call and call[0] == "claim_next" for call in database.calls))

    def test_unclaimable_target_does_not_contact_smtp(self):
        target = "00000000-0000-4000-8000-000000000001"
        database = TargetedDatabase()
        database.claim = None
        smtp = TargetedSMTP()
        worker = ReportingWorker(settings(), database, smtp_client=smtp, logger=self.logger)
        self.assertEqual(worker.send_delivery(target), 3)
        self.assertEqual(smtp.sent, [])

    def test_denied_recipient_is_not_sent(self):
        target = "00000000-0000-4000-8000-000000000001"
        denied = {**recipient(), "is_allowed": False, "denial_code": "inactive_approval_missing_or_mismatched"}
        database = TargetedDatabase(validation=denied)
        smtp = TargetedSMTP()
        worker = ReportingWorker(settings(), database, smtp_client=smtp, logger=self.logger)
        self.assertEqual(worker.send_delivery(target), 1)
        self.assertEqual(smtp.sent, [])


if __name__ == "__main__":
    unittest.main()
