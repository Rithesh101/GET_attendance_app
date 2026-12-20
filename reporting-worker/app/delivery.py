from .exceptions import SMTPDeliveryError
from .report_builder import build_report


class DeliveryProcessor:
    def __init__(self, database, smtp_client, logger):
        self.database = database
        self.smtp_client = smtp_client
        self.logger = logger
        self.counts = {"successful_deliveries": 0, "retryable_failures": 0, "permanent_failures": 0, "suppressed_deliveries": 0}

    def prepare_claim(self, claim):
        delivery_id = claim["claimed_delivery_id"]
        token = claim["claim_token"]
        validation = self.database.validate_claimed_recipient(delivery_id, token)
        if not validation or not validation.get("is_allowed"):
            self.logger.warning(
                "claimed recipient did not pass current validation delivery_id=%s denial=%s",
                delivery_id,
                (validation or {}).get("denial_code", "missing_validation"),
            )
            self.counts["suppressed_deliveries"] += 1
            return None
        scope = str(claim["delivery_scope"])
        rows = self.database.fetch_claimed_rows(delivery_id, token, scope)
        report = build_report(claim, validation, rows)
        return validation, report

    def send_claim(self, claim):
        delivery_id = claim["claimed_delivery_id"]
        token = claim["claim_token"]
        try:
            prepared = self.prepare_claim(claim)
        except (KeyError, TypeError, ValueError):
            # A malformed report is a recipient-specific permanent failure. No
            # SMTP attempt or guard has begun at this point.
            self.database.record_delivery_result(
                delivery_id, token, "permanent", error_code="REPORT_BUILD_FAILED"
            )
            self.logger.error("report generation failed delivery_id=%s", delivery_id)
            self.counts["permanent_failures"] += 1
            return False
        if prepared is None:
            # claim_next_delivery already rejects ineligible destinations. If a
            # profile changes between claim and validation, allow lease recovery
            # rather than manufacturing an unlisted transition.
            return False

        _, report = prepared
        attempt = self.database.begin_smtp_attempt(delivery_id, token)
        if not attempt:
            self.logger.info("delivery suppressed during final validation delivery_id=%s", delivery_id)
            self.counts["suppressed_deliveries"] += 1
            return False

        should_halt = False
        guard_release_failed = False
        try:
            try:
                outcome = self.smtp_client.send(attempt["to_email"], attempt["message_id"], report)
            except SMTPDeliveryError as exc:
                self.database.record_delivery_result(
                    delivery_id,
                    token,
                    exc.result,
                    error_code=exc.error_code,
                    smtp_status_code=exc.smtp_status_code,
                )
                should_halt = exc.halt_worker
                self.counts["retryable_failures" if exc.result == "retryable" else "permanent_failures"] += 1
                self.logger.error(
                    "SMTP delivery failed delivery_id=%s code=%s result=%s",
                    delivery_id,
                    exc.error_code,
                    exc.result,
                )
            except Exception:
                # Outcome may be ambiguous after message submission. Retry is bounded
                # in PostgreSQL; a duplicate remains possible after SMTP acceptance.
                self.database.record_delivery_result(
                    delivery_id, token, "retryable", error_code="SMTP_AMBIGUOUS"
                )
                should_halt = True
                self.counts["retryable_failures"] += 1
                self.logger.error("unexpected SMTP failure delivery_id=%s; outcome may be ambiguous", delivery_id)
            else:
                self.database.record_delivery_result(
                    delivery_id,
                    token,
                    "accepted",
                    provider_message_id=None,
                    smtp_status_code=outcome["smtp_status_code"],
                )
                self.logger.info(
                    "delivery accepted delivery_id=%s attempt=%s rows=%s",
                    delivery_id,
                    attempt["attempt_number"],
                    report.row_count,
                )
                self.counts["successful_deliveries"] += 1
        finally:
            try:
                released = self.database.release_smtp_guard(delivery_id, token)
                if not released:
                    guard_release_failed = True
                    self.logger.warning("SMTP guard was not released delivery_id=%s", delivery_id)
            except Exception:
                guard_release_failed = True
                self.logger.error("SMTP guard release failed delivery_id=%s", delivery_id)

        if guard_release_failed:
            raise RuntimeError("SMTP guard release failed; worker halted")
        if should_halt:
            raise RuntimeError("SMTP operational failure; worker halted after recording the current attempt")
        return True
