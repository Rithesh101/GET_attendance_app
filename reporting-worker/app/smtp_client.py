from email.message import EmailMessage
from email.policy import SMTP
import re
import smtplib
import ssl
import socket

from .exceptions import SMTPAuthenticationFailure, SMTPConfigurationFailure, SMTPDeliveryError


EMAIL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$")
MESSAGE_ID_RE = re.compile(r"^<[0-9a-fA-F-]{36}@office-attendance\.local>$")


def _validate_address(address):
    return bool(address and "\r" not in address and "\n" not in address and EMAIL_RE.fullmatch(address))


class GmailSMTPClient:
    def __init__(self, settings, *, smtp_factory=None, ssl_context_factory=None, max_message_bytes=20 * 1024 * 1024):
        self.settings = settings
        self.smtp_factory = smtp_factory or smtplib.SMTP
        self.ssl_context_factory = ssl_context_factory or ssl.create_default_context
        self.max_message_bytes = max_message_bytes

    def send(self, recipient, message_id, report):
        if not _validate_address(recipient):
            raise SMTPDeliveryError("permanent", "RECIPIENT_INVALID")
        if not _validate_address(self.settings.smtp_from or ""):
            raise SMTPConfigurationFailure("SMTP_SENDER_INVALID")
        if not MESSAGE_ID_RE.fullmatch(message_id or ""):
            raise SMTPConfigurationFailure("SMTP_MESSAGE_ID_INVALID")

        message = EmailMessage(policy=SMTP)
        message["Subject"] = report.subject
        message["From"] = self.settings.smtp_from
        message["To"] = recipient
        message["Message-ID"] = message_id
        message.set_content(report.text)
        message.add_alternative(report.html, subtype="html")
        message.add_attachment(
            report.csv_bytes,
            maintype="text",
            subtype="csv",
            filename=report.filename,
            cte="base64",
            params={"charset": "utf-8"},
        )
        if len(message.as_bytes()) > self.max_message_bytes:
            raise SMTPDeliveryError("permanent", "MESSAGE_TOO_LARGE")

        stage = "connect"
        try:
            with self.smtp_factory(
                self.settings.smtp_host,
                self.settings.smtp_port,
                timeout=self.settings.smtp_timeout,
            ) as server:
                server.ehlo()
                stage = "tls"
                server.starttls(context=self.ssl_context_factory())
                server.ehlo()
                stage = "authentication"
                server.login(self.settings.smtp_username, self.settings.smtp_password)
                stage = "sending"
                refused = server.send_message(
                    message,
                    from_addr=self.settings.smtp_from,
                    to_addrs=[recipient],
                )
        except smtplib.SMTPAuthenticationError:
            raise SMTPAuthenticationFailure() from None
        except smtplib.SMTPRecipientsRefused as exc:
            code = next((int(item[0]) for item in exc.recipients.values() if item), None)
            result = "retryable" if code is not None and 400 <= code < 500 else "permanent"
            raise SMTPDeliveryError(result, "SMTP_RECIPIENT_REJECTED", code) from None
        except smtplib.SMTPDataError as exc:
            code = int(exc.smtp_code)
            result = "retryable" if 400 <= code < 500 else "permanent"
            raise SMTPDeliveryError(result, "SMTP_DATA_REJECTED", code) from None
        except (ssl.SSLError, smtplib.SMTPNotSupportedError):
            raise SMTPConfigurationFailure("SMTP_TLS_CONFIG") from None
        except (smtplib.SMTPConnectError, smtplib.SMTPHeloError):
            raise SMTPDeliveryError("retryable", "SMTP_SERVER_REJECTED", halt_worker=True) from None
        except smtplib.SMTPServerDisconnected:
            error_code = "SMTP_AMBIGUOUS" if stage == "sending" else "SMTP_CONNECTION"
            raise SMTPDeliveryError("retryable", error_code, halt_worker=False) from None
        except (TimeoutError, socket.timeout):
            error_code = "SMTP_AMBIGUOUS" if stage == "sending" else "SMTP_TIMEOUT"
            raise SMTPDeliveryError("retryable", error_code, halt_worker=False) from None
        except smtplib.SMTPResponseException as exc:
            code = int(exc.smtp_code)
            if stage in {"tls", "authentication"}:
                raise SMTPConfigurationFailure("SMTP_SERVER_CONFIG") from None
            result = "retryable" if 400 <= code < 500 else "permanent"
            raise SMTPDeliveryError(result, "SMTP_RESPONSE", code) from None
        except OSError:
            error_code = "SMTP_AMBIGUOUS" if stage == "sending" else "SMTP_CONNECTION"
            raise SMTPDeliveryError("retryable", error_code, halt_worker=False) from None

        if refused:
            # A single recipient is configured. Treat any unexpected refusal map as
            # a recipient rejection and never infer success from a partial send.
            code = next((int(item[0]) for item in refused.values() if item), None)
            result = "retryable" if code is not None and 400 <= code < 500 else "permanent"
            raise SMTPDeliveryError(result, "SMTP_RECIPIENT_REJECTED", code)
        return {"accepted": True, "smtp_status_code": 250}
