import logging
import json
from datetime import datetime, timezone


class JsonFormatter(logging.Formatter):
    def format(self, record):
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "event": record.getMessage(),
        }
        for key in ("job_name", "run_id", "error_category", "deliveries_claimed", "successful_deliveries", "retryable_failures", "permanent_failures", "suppressed_deliveries", "expired_claims_recovered", "periods_reconciled", "delivery_rows_touched", "duration_seconds", "error_type", "safe_detail"):
            if hasattr(record, key):
                payload[key] = getattr(record, key)
        return json.dumps(payload, separators=(",", ":"), default=str)


def configure_logging(level="INFO"):
    numeric_level = getattr(logging, str(level).upper(), logging.INFO)
    logging.basicConfig(
        level=numeric_level,
        handlers=[logging.StreamHandler()],
    )
    for handler in logging.getLogger().handlers:
        handler.setFormatter(JsonFormatter())
