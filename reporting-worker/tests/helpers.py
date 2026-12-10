from datetime import datetime, timezone
from types import SimpleNamespace


START = datetime(2026, 11, 1, 18, 30, tzinfo=timezone.utc)
END = datetime(2026, 11, 8, 18, 30, tzinfo=timezone.utc)


def delivery(scope="employee_self"):
    return {
        "claimed_delivery_id": "00000000-0000-4000-8000-000000000001",
        "claim_token": "00000000-0000-4000-8000-000000000002",
        "report_type": "weekly",
        "delivery_scope": scope,
        "period_start": START,
        "period_end": END,
        "attempt_count": 0,
        "lease_expires_at": END,
    }


def recipient(scope="employee_self"):
    return {
        "is_allowed": True,
        "resolved_profile_id": "00000000-0000-4000-8000-000000000003",
        "resolved_email": "employee@example.invalid",
        "display_name": "Sample Employee",
        "report_type": "weekly",
        "delivery_scope": scope,
        "period_start": START,
        "period_end": END,
        "denial_code": None,
    }


def rows(scope="employee_self"):
    own = {
        "attendance_id": "00000000-0000-4000-8000-000000000010",
        "punch_in_at": datetime(2026, 11, 2, 4, 0, tzinfo=timezone.utc),
        "punch_out_at": datetime(2026, 11, 2, 12, 0, tzinfo=timezone.utc),
    }
    if scope == "admin_team":
        own.update({"employee_profile_id": "00000000-0000-4000-8000-000000000003", "employee_name": "Sample Employee"})
    return [own]


def settings(**overrides):
    values = {
        "database_url": "postgresql://report_worker:placeholder@127.0.0.1:54322/postgres",
        "database_sslmode": "disable",
        "database_sslrootcert": None,
        "smtp_host": "smtp.gmail.com",
        "smtp_port": 587,
        "smtp_username": "sender@example.invalid",
        "smtp_password": "test-password-do-not-log",
        "smtp_from": "sender@example.invalid",
        "smtp_timeout": 30,
        "lease_seconds": 300,
        "log_level": "CRITICAL",
    }
    values.update(overrides)
    return SimpleNamespace(**values)
