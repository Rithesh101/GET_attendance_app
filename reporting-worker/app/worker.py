import argparse
from contextlib import contextmanager
import logging
import os
from pathlib import Path
import signal
import tempfile
import time
import uuid

from .config import Settings
from .database import Database
from .delivery import DeliveryProcessor
from .exceptions import ConfigurationError
from .logging_config import configure_logging
from .report_builder import build_report
from .smtp_client import GmailSMTPClient


def _log(logger, level, message, **fields):
    logger.log(level, message, extra=fields)


@contextmanager
def single_instance(path):
    """Hold an OS advisory lock for the process lifetime; kernel releases it on crash."""
    lock_path = Path(path)
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    handle = lock_path.open("a+")
    try:
        if os.name == "nt":
            import msvcrt
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise RuntimeError("another worker instance is active") from None
        else:
            import fcntl
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise RuntimeError("another worker instance is active") from None
        yield
    finally:
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        handle.close()


class ReportingWorker:
    def __init__(self, settings, database, *, smtp_client=None, logger=None, job_name="manual", run_id=None, stop_event=None):
        self.settings = settings
        self.database = database
        self.smtp_client = smtp_client
        self.logger = logger or logging.getLogger("reporting_worker")
        self.job_name = job_name
        self.run_id = run_id or str(uuid.uuid4())
        self.stop_event = stop_event

    def dry_run(self):
        started = time.monotonic()
        reconciliation = self.database.reconcile_due_periods()
        preview = self.database.preview_next_delivery(self.settings.lease_seconds)
        _log(self.logger, logging.INFO, "dry_run_complete", job_name=self.job_name, run_id=self.run_id,
             deliveries_claimed=0, successful_deliveries=0, retryable_failures=0, permanent_failures=0,
             suppressed_deliveries=0, expired_claims_recovered=0,
             periods_reconciled=reconciliation.get("periods_reconciled", 0),
             delivery_rows_touched=reconciliation.get("delivery_rows_touched", 0),
             eligible_delivery=bool(preview), duration_seconds=round(time.monotonic() - started, 3), error_category="none")
        return 0

    def send(self):
        if self.smtp_client is None:
            raise ConfigurationError("SMTP is unavailable; --send requires complete SMTP configuration")
        started = time.monotonic()
        claimed = recovered = 0
        try:
            recovered = self.database.recover_expired_claims()
            reconciliation = self.database.reconcile_due_periods()
            processor = DeliveryProcessor(self.database, self.smtp_client, self.logger)
            while not (self.stop_event and self.stop_event.is_set()):
                runtime_limit = getattr(self.settings, "max_runtime_seconds", min(240, self.settings.lease_seconds - 1))
                if time.monotonic() - started >= runtime_limit:
                    _log(self.logger, logging.ERROR, "runtime_limit_reached", job_name=self.job_name, run_id=self.run_id, error_category="runtime_limit")
                    return 1
                claim = self.database.claim_next_delivery(self.settings.lease_seconds)
                if claim is None:
                    break
                claimed += 1
                processor.send_claim(claim)
            counts = processor.counts
            _log(self.logger, logging.INFO, "run_finished", job_name=self.job_name, run_id=self.run_id,
                 deliveries_claimed=claimed, expired_claims_recovered=recovered,
                 periods_reconciled=reconciliation.get("periods_reconciled", 0),
                 delivery_rows_touched=reconciliation.get("delivery_rows_touched", 0),
                 duration_seconds=round(time.monotonic() - started, 3), **counts,
                 error_category="shutdown_requested" if self.stop_event and self.stop_event.is_set() else "none")
            return 143 if self.stop_event and self.stop_event.is_set() else 0
        except Exception as exc:
            _log(self.logger, logging.ERROR, "run_failed", job_name=self.job_name, run_id=self.run_id,
                 deliveries_claimed=claimed, expired_claims_recovered=recovered,
                 duration_seconds=round(time.monotonic() - started, 3),
                 successful_deliveries=0, retryable_failures=0, permanent_failures=0, suppressed_deliveries=0,
                 error_category="configuration" if isinstance(exc, ConfigurationError) else "worker")
            return 2 if isinstance(exc, ConfigurationError) else 1


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Local attendance reporting worker")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true", help="Preview one eligible report without sending")
    mode.add_argument("--send", action="store_true", help="Send eligible reports through Gmail Workspace SMTP")
    parser.add_argument("--job-name", default=os.environ.get("REPORT_JOB_NAME", "manual"), help="Operational job label")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    run_id = str(uuid.uuid4())
    try:
        settings = Settings.from_env(send=args.send)
    except ConfigurationError:
        configure_logging()
        _log(logging.getLogger("reporting_worker"), logging.ERROR, "configuration_rejected", job_name=args.job_name, run_id=run_id, error_category="configuration")
        return 2
    configure_logging(settings.log_level)
    logger = logging.getLogger("reporting_worker")
    started = time.monotonic()
    stop_event = __import__("threading").Event()
    previous = {}
    for sig in (signal.SIGTERM, signal.SIGINT):
        previous[sig] = signal.signal(sig, lambda _signum, _frame: stop_event.set())
    database = None
    try:
        _log(logger, logging.INFO, "run_started", job_name=args.job_name, run_id=run_id)
        local_uid = getattr(os, "getuid", lambda: "user")()
        lock_path = os.environ.get("REPORT_LOCK_FILE", os.path.join(tempfile.gettempdir(), f"office-attendance-reporting-{local_uid}.lock"))
        with single_instance(lock_path):
            database = Database.connect(settings)
            worker = ReportingWorker(settings, database, smtp_client=GmailSMTPClient(settings) if args.send else None,
                                     logger=logger, job_name=args.job_name, run_id=run_id, stop_event=stop_event)
            result = worker.send() if args.send else worker.dry_run()
        return result
    except ConfigurationError:
        _log(logger, logging.ERROR, "configuration_rejected", job_name=args.job_name, run_id=run_id, error_category="configuration")
        return 2
    except Exception as exc:
        _log(logger, logging.ERROR, "run_failed", job_name=args.job_name, run_id=run_id,
             duration_seconds=round(time.monotonic() - started, 3),
             error_category="single_instance" if "another worker instance" in str(exc) else "database_or_worker")
        return 1
    finally:
        if database is not None:
            try:
                database.close()
            except Exception:
                _log(logger, logging.WARNING, "database_close_failed", job_name=args.job_name, run_id=run_id, error_category="cleanup")
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    raise SystemExit(main())
