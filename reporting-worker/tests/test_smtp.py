from email import message_from_bytes
from email.policy import default
import smtplib
import ssl
import unittest

from app.exceptions import SMTPAuthenticationFailure, SMTPDeliveryError
from app.report_builder import build_report
from app.smtp_client import GmailSMTPClient
from tests.helpers import END, START, recipient, rows, settings


class FakeSMTP:
    def __init__(self, *, login_error=None, send_error=None, refused=None):
        self.login_error = login_error
        self.send_error = send_error
        self.refused = refused or {}
        self.started_tls_with = None
        self.sent_message = None
        self.recipients = None
        self.login_args = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def ehlo(self):
        return 250, b"ok"

    def starttls(self, *, context):
        self.started_tls_with = context
        return 220, b"ready"

    def login(self, username, password):
        self.login_args = (username, password)
        if self.login_error:
            raise self.login_error
        return 235, b"ok"

    def send_message(self, message, *, from_addr, to_addrs):
        if self.send_error:
            raise self.send_error
        self.sent_message = message
        self.from_addr = from_addr
        self.recipients = list(to_addrs)
        return self.refused


def built_report():
    return build_report({
        "report_type": "weekly",
        "delivery_scope": "employee_self",
        "period_start": START,
        "period_end": END,
    }, recipient(), rows())


class GmailSMTPTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeSMTP()
        self.client = GmailSMTPClient(settings(), smtp_factory=lambda *_args, **_kwargs: self.fake)

    def test_success_uses_verified_starttls_and_single_authorized_recipient(self):
        result = self.client.send(
            "employee@example.invalid",
            "<00000000-0000-4000-8000-000000000001@office-attendance.local>",
            built_report(),
        )
        self.assertEqual(result, {"accepted": True, "smtp_status_code": 250})
        self.assertEqual(self.fake.recipients, ["employee@example.invalid"])
        self.assertEqual(self.fake.from_addr, "sender@example.invalid")
        self.assertTrue(self.fake.started_tls_with.check_hostname)
        self.assertEqual(self.fake.started_tls_with.verify_mode, ssl.CERT_REQUIRED)
        self.assertEqual(self.fake.login_args, ("sender@example.invalid", "test-password-do-not-log"))
        self.assertEqual(self.fake.sent_message["Message-ID"], "<00000000-0000-4000-8000-000000000001@office-attendance.local>")
        parsed = message_from_bytes(self.fake.sent_message.as_bytes(), policy=default)
        attachments = [part for part in parsed.walk() if part.get_filename()]
        self.assertEqual(len(attachments), 1)
        self.assertTrue(attachments[0].get_filename().endswith(".csv"))
        self.assertEqual(attachments[0].get_content_type(), "text/csv")
        self.assertEqual(attachments[0].get_content_disposition(), "attachment")
        self.assertEqual(parsed["To"], "employee@example.invalid")

    def test_authentication_failure_is_retryable_and_halts_worker(self):
        self.fake.login_error = smtplib.SMTPAuthenticationError(535, b"private server response")
        with self.assertRaises(SMTPAuthenticationFailure) as caught:
            self.client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.error_code, "SMTP_AUTH")
        self.assertTrue(caught.exception.halt_worker)
        self.assertEqual(caught.exception.result, "retryable")
        self.assertNotIn("private server response", str(caught.exception))

    def test_timeout_during_submission_is_ambiguous_and_retryable(self):
        self.fake.send_error = TimeoutError("synthetic timeout")
        with self.assertRaises(SMTPDeliveryError) as caught:
            self.client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.error_code, "SMTP_AMBIGUOUS")
        self.assertEqual(caught.exception.result, "retryable")

    def test_message_size_limit_rejects_before_opening_smtp(self):
        opened = []
        client = GmailSMTPClient(settings(), smtp_factory=lambda *_args, **_kwargs: opened.append(True), max_message_bytes=10)
        with self.assertRaises(SMTPDeliveryError) as caught:
            client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.error_code, "MESSAGE_TOO_LARGE")
        self.assertEqual(opened, [])

    def test_connection_failure_is_retryable_and_stops_batch(self):
        def fail_connect(*_args, **_kwargs):
            raise smtplib.SMTPConnectError(421, b"synthetic server rejection")
        client = GmailSMTPClient(settings(), smtp_factory=fail_connect)
        with self.assertRaises(SMTPDeliveryError) as caught:
            client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.result, "retryable")
        self.assertTrue(caught.exception.halt_worker)

    def test_5xx_recipient_rejection_is_permanent(self):
        self.fake.send_error = smtplib.SMTPRecipientsRefused({"employee@example.invalid": (550, b"rejected")})
        with self.assertRaises(SMTPDeliveryError) as caught:
            self.client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.error_code, "SMTP_RECIPIENT_REJECTED")
        self.assertEqual(caught.exception.result, "permanent")
        self.assertEqual(caught.exception.smtp_status_code, 550)

    def test_4xx_recipient_rejection_is_retryable(self):
        self.fake.send_error = smtplib.SMTPRecipientsRefused({"employee@example.invalid": (451, b"temporary")})
        with self.assertRaises(SMTPDeliveryError) as caught:
            self.client.send("employee@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        self.assertEqual(caught.exception.result, "retryable")
        self.assertEqual(caught.exception.smtp_status_code, 451)

    def test_recipient_override_and_header_injection_are_rejected(self):
        with self.assertRaises(SMTPDeliveryError):
            self.client.send("bad@example.invalid\r\nBcc:other@example.invalid", "<00000000-0000-4000-8000-000000000001@office-attendance.local>", built_report())
        with self.assertRaises(SMTPDeliveryError):
            self.client.send("employee@example.invalid", "<evil@example.invalid>\r\nBcc:x", built_report())


if __name__ == "__main__":
    unittest.main()
