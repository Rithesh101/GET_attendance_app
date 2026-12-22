"""Opt-in real-login integration check for the employee-admin SQL API.

This test creates an accepted invitation and immutable audit evidence. Run it
only against a newly created, disposable local Supabase project; removing that
test project is the safe cleanup because the audit ledger intentionally
forbids deleting its rows and referenced profiles.
"""

import os
import unittest
import uuid

try:
    import psycopg
    from psycopg.conninfo import conninfo_to_dict
except ImportError:  # pragma: no cover - environment dependent
    psycopg = None
    conninfo_to_dict = None


ADMIN_DSN = os.environ.get("EMPLOYEE_ADMIN_TEST_ADMIN_DSN", "")
EXECUTOR_DSN = os.environ.get("EMPLOYEE_ADMIN_TEST_EXECUTOR_DSN", "")
DISPOSABLE_ACK = os.environ.get("EMPLOYEE_ADMIN_TEST_DISPOSABLE_PROJECT", "")


def _loopback_dsn(dsn, expected_user):
    """Reject remote or unexpectedly identified connections without logging DSNs."""
    values = conninfo_to_dict(dsn)
    host = values.get("host", "")
    port = values.get("port", "")
    database = values.get("dbname", "")
    user = values.get("user", "")
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise AssertionError("Integration DSNs must use a loopback host")
    if not port or not port.isdigit() or not 1 <= int(port) <= 65535:
        raise AssertionError("Integration DSNs must specify an explicit local port")
    if database != "postgres" or user != expected_user:
        raise AssertionError("Integration DSN database or login identity is incorrect")
    return int(port)


@unittest.skipUnless(
    psycopg and ADMIN_DSN and EXECUTOR_DSN and DISPOSABLE_ACK == "yes",
    "NOT RUN: set isolated local executor/admin DSNs and acknowledge disposable project",
)
class EmployeeAdminExecutorIntegration(unittest.TestCase):
    def test_verified_invitation_acceptance_uses_real_executor_login(self):
        admin_port = _loopback_dsn(ADMIN_DSN, "postgres")
        executor_port = _loopback_dsn(EXECUTOR_DSN, "employee_admin_executor")
        if admin_port != executor_port:
            self.fail("Admin and executor connections must target the same isolated project")

        inviter_id, invitee_id, invitation_id = (uuid.uuid4() for _ in range(3))
        inviter_email = f"phase4k13a-admin-{inviter_id}@example.invalid"
        invitee_email = f"phase4k13a-employee-{invitee_id}@example.invalid"

        # The setup is committed so the separately authenticated executor can
        # see it. Cleanup is by retiring this newly created disposable project;
        # the append-only audit row intentionally prevents row-level deletion.
        with psycopg.connect(ADMIN_DSN) as admin:
            with admin.cursor() as cur:
                cur.execute(
                    """insert into auth.users
                       (id,aud,role,email,encrypted_password,email_confirmed_at,
                        raw_user_meta_data,created_at,updated_at)
                       values (%s,'authenticated','authenticated',%s,'',now(),'{}',now(),now()),
                              (%s,'authenticated','authenticated',%s,'',now(),
                               jsonb_build_object('invitation_id',%s::text),now(),now())""",
                    (inviter_id, inviter_email, invitee_id, invitee_email, invitation_id),
                )
                cur.execute(
                    """insert into public.profiles(id,full_name,email,department,role,is_active)
                       values (%s,'Phase 4K.13A integration admin',%s,'Ops','admin',true)""",
                    (inviter_id, inviter_email),
                )
                cur.execute(
                    """insert into public.employee_invitations
                       (id,email,full_name,department,auth_user_id,invitation_status,
                        invited_by,expires_at)
                       values (%s,%s,'Phase 4K.13A integration employee','Ops',%s,'pending',%s,now()+interval '1 hour')""",
                    (invitation_id, invitee_email, invitee_id, inviter_id),
                )

        with psycopg.connect(EXECUTOR_DSN) as executor:
            with executor.cursor() as cur:
                cur.execute(
                    """select session_user, r.rolsuper,
                              coalesce((select bool_or(has_table_privilege(session_user,c.oid,
                                        'select,insert,update,delete,truncate,references,trigger'))
                                        from pg_class c join pg_namespace n on n.oid=c.relnamespace
                                        where c.relkind in ('r','p','v','m','f')
                                          and n.nspname not in ('pg_catalog','information_schema')
                                          and not exists(select 1 from pg_depend d
                                            where d.classid='pg_class'::regclass and d.objid=c.oid
                                              and d.refclassid='pg_extension'::regclass and d.deptype='e')),false),
                              coalesce((select bool_or(has_sequence_privilege(session_user,s.oid,'usage,select,update'))
                                        from pg_class s join pg_namespace n on n.oid=s.relnamespace
                                        where s.relkind='S' and n.nspname not in ('pg_catalog','information_schema')),false),
                              has_function_privilege(session_user,
                                'public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
                              has_function_privilege('service_role',
                                'public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
                              has_function_privilege('authenticated',
                                'public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute'),
                              has_function_privilege('anon',
                                'public.employee_admin_profile_api(text,uuid,uuid,text,text,text,uuid)','execute')
                       from pg_roles r where r.rolname=session_user"""
                )
                identity = cur.fetchone()
                self.assertEqual(identity[0], "employee_admin_executor")
                self.assertFalse(identity[1], "executor must not be a superuser")
                self.assertFalse(identity[2], "executor must have no effective application-table privileges")
                self.assertFalse(identity[3], "executor must have no direct application-sequence privileges")
                self.assertTrue(identity[4], "executor must have EXECUTE on the scoped API")
                self.assertFalse(identity[5], "service_role must not have EXECUTE on the scoped API")
                self.assertFalse(identity[6], "authenticated must not have EXECUTE on the scoped API")
                self.assertFalse(identity[7], "anon must not have EXECUTE on the scoped API")

                # A mismatched (unknown) invitation must be rejected without
                # changing the valid pending invitation.
                with self.assertRaises(psycopg.Error) as rejected:
                    cur.execute(
                        "select public.employee_admin_profile_api('accept_invitation',%s,%s,%s,%s,%s,%s)",
                        (invitee_id, invitee_id, invitee_email, "Employee", "Ops", uuid.uuid4()),
                    )
                self.assertEqual(rejected.exception.sqlstate, "42501")
                executor.rollback()

                cur.execute(
                    "select public.employee_admin_profile_api('accept_invitation',%s,%s,%s,%s,%s,%s)",
                    (invitee_id, invitee_id, invitee_email, "Phase 4K.13A integration employee", "Ops", invitation_id),
                )
                self.assertEqual(cur.fetchone()[0], {"success": True})

        with psycopg.connect(ADMIN_DSN) as admin:
            with admin.cursor() as cur:
                cur.execute("select role::text,is_active,email from public.profiles where id=%s", (invitee_id,))
                self.assertEqual(cur.fetchone(), ("employee", True, invitee_email))
                cur.execute(
                    "select invitation_status,accepted_at is not null from public.employee_invitations where id=%s",
                    (invitation_id,),
                )
                self.assertEqual(cur.fetchone(), ("accepted", True))
                cur.execute(
                    """select count(*) from public.employee_admin_audit
                       where actor_profile_id=%s and target_profile_id=%s
                         and invitation_id=%s and event_type='invitation_accepted'""",
                    (invitee_id, invitee_id, invitation_id),
                )
                self.assertEqual(cur.fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()
