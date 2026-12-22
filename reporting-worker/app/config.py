from dataclasses import dataclass, field
from urllib.parse import unquote, urlsplit
import os
import re
from pathlib import Path

from .exceptions import ConfigurationError


LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
STAGING_PROJECT_REF = "irsmmxgwzvoxlsmolhjk"
REHEARSAL_PROJECT_REF = "fntvrfaqxmangctugzhi"
PRODUCTION_PROJECT_REF = "hvncsmosxmyrnrwrouao"
APPROVED_PROJECT_REFS = {STAGING_PROJECT_REF, REHEARSAL_PROJECT_REF, PRODUCTION_PROJECT_REF}
STAGING_DIRECT_HOST = f"db.{STAGING_PROJECT_REF}.supabase.co"
REHEARSAL_DIRECT_HOST = f"db.{REHEARSAL_PROJECT_REF}.supabase.co"
PRODUCTION_DIRECT_HOST = f"db.{PRODUCTION_PROJECT_REF}.supabase.co"
STAGING_SESSION_POOLER_HOST = "aws-1-ap-south-1.pooler.supabase.com"
REHEARSAL_SESSION_POOLER_HOST = "aws-1-ap-southeast-2.pooler.supabase.com"
PRODUCTION_SESSION_POOLER_HOST = "aws-1-ap-southeast-2.pooler.supabase.com"
EMAIL_RE = re.compile(r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$")


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    database_sslmode: str
    expected_project_ref: str | None = None
    database_sslrootcert: str | None = field(default=None, repr=False)
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_username: str | None = field(default=None, repr=False)
    smtp_password: str | None = field(default=None, repr=False)
    smtp_from: str | None = field(default=None, repr=False)
    smtp_timeout: float = 30.0
    lease_seconds: int = 300
    log_level: str = "INFO"
    max_runtime_seconds: int = 240

    @classmethod
    def from_env(cls, *, send=False, environ=None):
        env = os.environ if environ is None else environ
        database_url = _secret(env, "REPORT_DATABASE_URL", "REPORT_DATABASE_URL_FILE").strip()
        if not database_url:
            raise ConfigurationError("REPORT_DATABASE_URL is required")

        try:
            parsed = urlsplit(database_url)
            hostname = parsed.hostname
            port = parsed.port
        except ValueError:
            raise ConfigurationError("REPORT_DATABASE_URL is malformed") from None
        if parsed.scheme not in {"postgresql", "postgres"} or not hostname:
            raise ConfigurationError("REPORT_DATABASE_URL must be a PostgreSQL URL")
        if parsed.query or parsed.fragment:
            raise ConfigurationError("REPORT_DATABASE_URL must not contain query parameters or fragments")

        username = unquote(parsed.username or "")
        is_local = hostname.casefold() in LOCAL_HOSTS
        expected_ref = env.get("REPORT_EXPECTED_PROJECT_REF", "").strip()
        database_sslrootcert = env.get("REPORT_DATABASE_SSLROOTCERT", "").strip() or None

        if is_local:
            if username != "report_worker":
                raise ConfigurationError("Local REPORT_DATABASE_URL must use the report_worker identity")
        else:
            if expected_ref not in APPROVED_PROJECT_REFS:
                raise ConfigurationError("REPORT_EXPECTED_PROJECT_REF must identify an explicitly approved staging, rehearsal, or production project")

            host = hostname.casefold()
            if host in {STAGING_DIRECT_HOST, REHEARSAL_DIRECT_HOST, PRODUCTION_DIRECT_HOST}:
                if host != f"db.{expected_ref}.supabase.co":
                    raise ConfigurationError("Database host does not match REPORT_EXPECTED_PROJECT_REF")
                if username != "report_worker":
                    raise ConfigurationError("Direct staging connections must use the report_worker identity")
                if port not in (None, 5432):
                    raise ConfigurationError("Direct staging connections must use PostgreSQL port 5432")
            elif (host == STAGING_SESSION_POOLER_HOST and expected_ref == STAGING_PROJECT_REF) or (
                host == REHEARSAL_SESSION_POOLER_HOST and expected_ref == REHEARSAL_PROJECT_REF
            ) or (host == PRODUCTION_SESSION_POOLER_HOST and expected_ref == PRODUCTION_PROJECT_REF):
                expected_pooler_user = f"report_worker.{expected_ref}"
                if username != expected_pooler_user:
                    raise ConfigurationError("Session Pooler connections must use the project-qualified report_worker identity")
                if port != 5432:
                    raise ConfigurationError("Session Pooler connections must use port 5432")
                if parsed.path != "/postgres":
                    raise ConfigurationError("Session Pooler connections must target the postgres database")
                if not database_sslrootcert:
                    raise ConfigurationError("Session Pooler connections require REPORT_DATABASE_SSLROOTCERT")
                ca_path = Path(database_sslrootcert)
                if not ca_path.is_absolute():
                    raise ConfigurationError("REPORT_DATABASE_SSLROOTCERT must be an absolute path")
                if not ca_path.is_file():
                    raise ConfigurationError("REPORT_DATABASE_SSLROOTCERT must point to an installed CA certificate file")
            else:
                raise ConfigurationError("REPORT_DATABASE_URL host is not an approved database endpoint for the pinned project")

        requested_sslmode = env.get("REPORT_DATABASE_SSLMODE", "disable" if is_local else "verify-full").strip().lower()
        if is_local:
            if requested_sslmode not in {"disable", "verify-full"}:
                raise ConfigurationError("Local database SSL mode must be disable or verify-full")
        elif requested_sslmode != "verify-full":
            raise ConfigurationError("Non-local database connections require sslmode=verify-full")

        try:
            smtp_port = int(env.get("REPORT_SMTP_PORT", "587"))
            smtp_timeout = float(env.get("REPORT_SMTP_TIMEOUT", "30"))
            lease_seconds = int(env.get("REPORT_DELIVERY_LEASE_SECONDS", "300"))
        except ValueError as exc:
            raise ConfigurationError("SMTP, timeout, and lease settings must be numeric") from exc
        if smtp_port != 587:
            raise ConfigurationError("Gmail Workspace SMTP must use port 587")
        if not 60 <= lease_seconds <= 1800:
            raise ConfigurationError("REPORT_DELIVERY_LEASE_SECONDS must be between 60 and 1800")
        if not 1 <= smtp_timeout <= 300:
            raise ConfigurationError("REPORT_SMTP_TIMEOUT must be between 1 and 300 seconds")
        try:
            max_runtime_seconds = int(env.get("REPORT_MAX_RUNTIME_SECONDS", "240"))
        except ValueError:
            raise ConfigurationError("REPORT_MAX_RUNTIME_SECONDS must be an integer") from None
        if not 60 <= max_runtime_seconds <= 7200 or lease_seconds <= max_runtime_seconds:
            raise ConfigurationError("Maximum runtime must be 60–7200 seconds and shorter than the delivery lease")

        smtp_host = env.get("REPORT_SMTP_HOST", "smtp.gmail.com").strip().lower()
        if smtp_host != "smtp.gmail.com":
            raise ConfigurationError("REPORT_SMTP_HOST must be smtp.gmail.com")

        smtp_username = env.get("REPORT_SMTP_USERNAME", "").strip()
        smtp_password = _secret(env, "REPORT_SMTP_PASSWORD", "REPORT_SMTP_PASSWORD_FILE")
        smtp_from = env.get("REPORT_SMTP_FROM", "").strip()
        if send:
            if not smtp_username or not smtp_password or not smtp_from:
                raise ConfigurationError("SMTP username, password, and sender are required for --send")
            if not EMAIL_RE.fullmatch(smtp_username) or not EMAIL_RE.fullmatch(smtp_from):
                raise ConfigurationError("SMTP username and sender must be valid email addresses")
            if smtp_username.casefold() != smtp_from.casefold():
                raise ConfigurationError("REPORT_SMTP_FROM must match the authenticated Workspace account")

        return cls(
            database_url=database_url,
            expected_project_ref=expected_ref or None,
            database_sslmode=requested_sslmode,
            database_sslrootcert=database_sslrootcert,
            smtp_host=smtp_host,
            smtp_port=smtp_port,
            smtp_username=smtp_username or None,
            smtp_password=smtp_password or None,
            smtp_from=smtp_from or None,
            smtp_timeout=smtp_timeout,
            lease_seconds=lease_seconds,
            log_level=env.get("REPORT_LOG_LEVEL", "INFO").upper(),
            max_runtime_seconds=max_runtime_seconds,
        )


def _secret(env, value_name, file_name):
    """Read secret values directly or from systemd-provided credential files."""
    value = env.get(value_name)
    path = env.get(file_name)
    if value and path:
        raise ConfigurationError(f"Set only one of {value_name} and {file_name}")
    if path:
        try:
            return Path(path).read_text(encoding="utf-8").rstrip("\r\n")
        except OSError:
            raise ConfigurationError(f"Could not read credential file for {value_name}") from None
    return value or ""
