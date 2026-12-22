"""Exercise one synthetic delivery from independent worker DB sessions."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import os
from pathlib import Path
import sys
from threading import Barrier
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings
from app.database import Database


def main():
    settings = replace(Settings.from_env(send=False, environ=os.environ), lease_seconds=60)
    sessions = [Database.connect(settings), Database.connect(settings)]
    barrier = Barrier(2)
    try:
        for session in sessions:
            with session.connection.cursor() as cursor:
                cursor.execute("select current_user")
                if cursor.fetchone()["current_user"] != "report_worker":
                    raise AssertionError("a worker session did not authenticate as report_worker")

        def claim(database):
            barrier.wait(timeout=10)
            return database.claim_next_delivery(settings.lease_seconds)

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(claim, session) for session in sessions]
            results = [future.result(timeout=15) for future in futures]
        claims = [(index, claim) for index, claim in enumerate(results) if claim]
        if len(claims) != 1 or sum(result is None for result in results) != 1:
            raise AssertionError("independent sessions did not produce exactly one claim")

        owner_index, claim = claims[0]
        other_index = 1 - owner_index
        try:
            sessions[other_index].validate_claimed_recipient(
                claim["claimed_delivery_id"], "00000000-0000-4000-8000-000000000000"
            )
        except Exception as exc:
            if getattr(exc, "sqlstate", None) != "42501":
                raise
        else:
            raise AssertionError("a competing session reused a claim with an unrelated token")
        validation = sessions[owner_index].validate_claimed_recipient(claim["claimed_delivery_id"], claim["claim_token"])
        if not validation or not validation["is_allowed"]:
            raise AssertionError("synthetic designated admin claim did not validate")
        sessions[owner_index].fetch_claimed_rows(claim["claimed_delivery_id"], claim["claim_token"], "admin_team")
        attempt = sessions[owner_index].begin_smtp_attempt(claim["claimed_delivery_id"], claim["claim_token"])
        if not attempt or attempt["attempt_number"] != 1:
            raise AssertionError("SMTP attempt did not begin")

        # Closing this DB session models an abrupt worker exit during SMTP:
        # PostgreSQL releases its session advisory lock; the delivery lease remains.
        sessions[owner_index].close()
        sessions[owner_index] = None
        probe = Database.connect(settings)
        try:
            with probe.connection.cursor() as cursor:
                cursor.execute("select pg_try_advisory_lock(991100, pg_catalog.hashtext(%s::text)) as acquired", (validation["resolved_profile_id"],))
                acquired = cursor.fetchone()["acquired"]
                if acquired:
                    cursor.execute("select pg_advisory_unlock(991100, pg_catalog.hashtext(%s::text))", (validation["resolved_profile_id"],))
                if not acquired:
                    raise AssertionError("SMTP advisory lock survived DB session termination")
            recovered = probe.recover_expired_claims()
            if recovered != 0:
                raise AssertionError("unexpired delivery lease was recovered early")
            time.sleep(settings.lease_seconds + 1)
            recovered = probe.recover_expired_claims()
            if recovered != 1:
                raise AssertionError("expired delivery lease was not recovered exactly once")
            if probe.recover_expired_claims() != 0:
                raise AssertionError("repeated recovery changed an already recovered delivery")
            if probe.claim_next_delivery(settings.lease_seconds) is not None:
                raise AssertionError("recovered delivery ignored retry backoff")
        finally:
            probe.close()

        print("LOCAL_CONCURRENCY=PASS; independent_sessions=2; role=report_worker; same_delivery_claims=1; foreign_token_rejected=PASS; smtp_session_closed=PASS; advisory_lock_released=PASS; early_recovery=0; expired_recovery=1; repeated_recovery=0; retry_backoff=PASS")
    finally:
        for session in sessions:
            if session is not None:
                session.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"LOCAL_CONCURRENCY=FAIL; error_type={type(exc).__name__}; detail_redacted", file=sys.stderr)
        raise SystemExit(1)
