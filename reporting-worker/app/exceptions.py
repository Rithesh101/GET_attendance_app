class WorkerError(Exception):
    """Base class for safe, operator-facing worker failures."""


class ConfigurationError(WorkerError):
    """Configuration is incomplete or violates a security requirement."""


class DatabaseUnavailable(WorkerError):
    """The restricted database adapter could not complete an operation."""


class SMTPDeliveryError(WorkerError):
    def __init__(self, result, error_code, smtp_status_code=None, halt_worker=False):
        super().__init__(error_code)
        self.result = result
        self.error_code = error_code
        self.smtp_status_code = smtp_status_code
        self.halt_worker = halt_worker


class SMTPAuthenticationFailure(SMTPDeliveryError):
    def __init__(self):
        super().__init__("retryable", "SMTP_AUTH", halt_worker=True)


class SMTPConfigurationFailure(SMTPDeliveryError):
    def __init__(self, error_code="SMTP_TLS_CONFIG"):
        super().__init__("retryable", error_code, halt_worker=True)
