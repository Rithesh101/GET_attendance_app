from .exceptions import ConfigurationError


class Database:
    """Adapter limited to the reporting RPCs; no application table SQL exists here."""

    CONNECT_TIMEOUT_SECONDS = 5
    LOGIN_ROLE = "report_worker"

    def __init__(self, connection):
        self.connection = connection

    @classmethod
    def connect(cls, settings, connector=None):
        if connector is None:
            try:
                import psycopg
                from psycopg.rows import dict_row
            except ImportError as exc:
                raise ConfigurationError("Install reporting-worker requirements before connecting") from exc
            connector = psycopg.connect
            kwargs = {"row_factory": dict_row}
        else:
            kwargs = {}

        kwargs.update({"autocommit": True, "sslmode": settings.database_sslmode})
        if settings.database_sslrootcert:
            kwargs["sslrootcert"] = settings.database_sslrootcert
        connection = None
        try:
            kwargs["connect_timeout"] = cls.CONNECT_TIMEOUT_SECONDS
            connection = connector(settings.database_url, **kwargs)
            with connection.cursor() as cursor:
                cursor.execute("select session_user::text as session_user")
                identity = cursor.fetchone()
            actual_role = identity.get("session_user") if isinstance(identity, dict) else identity[0]
            if actual_role != cls.LOGIN_ROLE:
                connection.close()
                raise RuntimeError("Unexpected database login role")
        except Exception as exc:
            if connection is not None:
                try:
                    connection.close()
                except Exception:
                    pass
            # Log only the exception class; never expose DSNs, credentials, or server messages.
            sqlstate = getattr(exc, "sqlstate", None)
            errno = getattr(exc, "errno", None)
            message = str(exc).lower()
            if "password authentication failed" in message:
                reason = "authentication_rejected"
            elif "could not translate host name" in message or "name or service not known" in message or "temporary failure in name resolution" in message:
                reason = "dns_resolution"
            elif "timeout expired" in message or "connection timed out" in message:
                reason = "network_timeout"
            elif "certificate verify failed" in message or "self-signed certificate" in message or "unable to get local issuer" in message:
                reason = "tls_certificate_chain"
            elif "hostname mismatch" in message or "doesn't match" in message:
                reason = "tls_hostname_mismatch"
            elif "root certificate file" in message or "sslrootcert" in message:
                reason = "tls_ca_file"
            elif "ssl" in message or "tls" in message:
                reason = "tls_handshake"

            elif "connection refused" in message:
                reason = "connection_refused"
            else:
                reason = "database_connection_or_login"
            raise ConnectionError(
                f"Could not connect using report_worker; cause_type={type(exc).__name__}; "
                f"reason={reason}; sqlstate={sqlstate or 'none'}; errno={errno or 'none'}"
            ) from None
        return cls(connection)

    def close(self):
        self.connection.close()

    def _one(self, query, params=()):
        with self.connection.cursor() as cursor:
            cursor.execute(query, params)
            return cursor.fetchone()

    def _all(self, query, params=()):
        with self.connection.cursor() as cursor:
            cursor.execute(query, params)
            return cursor.fetchall()

    def reconcile_due_periods(self):
        row = self._one("select * from reporting_private.reconcile_due_periods()")
        return row or {"periods_reconciled": 0, "delivery_rows_touched": 0}

    def claim_next_delivery(self, lease_seconds):
        return self._one(
            "select * from reporting_private.claim_next_delivery(%s)",
            (lease_seconds,),
        )

    def claim_delivery_by_id(self, delivery_id, lease_seconds):
        """Claim exactly one pre-existing delivery; never scans or drains the queue."""
        return self._one(
            "select * from reporting_private.claim_delivery_by_id(%s, %s)",
            (delivery_id, lease_seconds),
        )

    def validate_claimed_recipient(self, delivery_id, claim_token):
        return self._one(
            "select * from reporting_private.validate_claimed_recipient(%s, %s)",
            (delivery_id, claim_token),
        )

    def fetch_claimed_rows(self, delivery_id, claim_token, scope):
        if scope == "employee_self":
            query = "select * from reporting_private.fetch_claimed_employee_rows(%s, %s)"
        elif scope == "admin_team":
            query = "select * from reporting_private.fetch_claimed_admin_rows(%s, %s)"
        else:
            raise ValueError("Unsupported delivery scope")
        return self._all(query, (delivery_id, claim_token))

    def begin_smtp_attempt(self, delivery_id, claim_token):
        return self._one(
            "select * from reporting_private.begin_smtp_attempt(%s, %s)",
            (delivery_id, claim_token),
        )

    def record_delivery_result(
        self,
        delivery_id,
        claim_token,
        result,
        provider_message_id=None,
        error_code=None,
        smtp_status_code=None,
    ):
        row = self._one(
            "select reporting_private.record_delivery_result(%s, %s, %s::reporting_private.smtp_result, %s, %s, %s) as delivery_status",
            (delivery_id, claim_token, result, provider_message_id, error_code, smtp_status_code),
        )
        return row["delivery_status"] if row else None

    def release_smtp_guard(self, delivery_id, claim_token):
        row = self._one(
            "select reporting_private.release_smtp_guard(%s, %s) as released",
            (delivery_id, claim_token),
        )
        return bool(row and row["released"])

    def recover_expired_claims(self):
        row = self._one("select reporting_private.recover_expired_claims() as recovered")
        return int(row["recovered"]) if row else 0

    def preview_next_delivery(self, lease_seconds):
        """Exercise claim/validate/fetch under a short transaction, then roll it back."""
        return self._preview_claim(
            lambda: self.claim_next_delivery(lease_seconds)
        )

    def preview_delivery_by_id(self, delivery_id, lease_seconds):
        """Preview only the requested delivery; the claim is rolled back."""
        return self._preview_claim(
            lambda: self.claim_delivery_by_id(delivery_id, lease_seconds)
        )

    def _preview_claim(self, claim_fn):
        self.connection.execute("begin")
        try:
            claim = claim_fn()
            if claim is None:
                result = None
            else:
                delivery_id = claim["claimed_delivery_id"]
                token = claim["claim_token"]
                recipient = self.validate_claimed_recipient(delivery_id, token)
                if not recipient or not recipient["is_allowed"]:
                    result = {"claim": claim, "recipient": recipient, "rows": []}
                else:
                    rows = self.fetch_claimed_rows(delivery_id, token, str(claim["delivery_scope"]))
                    result = {"claim": claim, "recipient": recipient, "rows": rows}
            self.connection.execute("rollback")
            return result
        except Exception:
            try:
                self.connection.execute("rollback")
            except Exception:
                pass
            raise
