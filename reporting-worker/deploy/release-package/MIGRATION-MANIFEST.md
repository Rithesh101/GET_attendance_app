# Ordered migration manifest and SHA-256 checksums

Generated from the current worktree during Phase 4I. These are release candidate hashes, not production migration-history results. Freeze the exact artifacts and compare before approval. Apply in this order using the approved migration runner.

| Order | File | SHA-256 |
|---:|---|---|
| 01 | `supabase/migrations/001_initial.sql` | `932ff855ab2493547fa53f9a1f4901d0cfc38c551f3e49581d978939fad43790` |
| 02 | `supabase/migrations/002_geofence_reload_and_gps_fix.sql` | `a51c838810b48f7ff137fc78f895a9da4fc7d8cc2d568965b7562590253a03a5` |
| 03 | `supabase/migrations/003_attendance_reporting_index.sql` | `b0689199499c4628daefd8a641afa56dde8b8299d4bf38f04b9c14a1910044a2` |
| 04 | `supabase/migrations/20261208010000_reporting_roles_and_private_schema.sql` | `19a6e4a07467faca12459e31aa1e787ba6b51b68d212cf259b84badb645562a8` |
| 05 | `supabase/migrations/20261208010100_inactive_email_approval_history.sql` | `4797f9b2999c06cab5105dd36fd471398584a517526001846c8df33fae37a70d` |
| 06 | `supabase/migrations/20261208010200_designated_admin_configuration.sql` | `9e34cb3cd13e677e446a0e11116b8891fcfc7be4d740be57b5bb600fa3655fb3` |
| 07 | `supabase/migrations/20261208010300_delivery_ledger.sql` | `321b811e50a5d4a1f24bfd71e9496b3b07f55aeb646b1dff2133291fab855c3f` |
| 08 | `supabase/migrations/20261208010400_reporting_claim_and_query_functions.sql` | `d9dd5caf6cb0273f88e84b91d47e454689d3b0f4c59d04f8d3f54a0dba38b427` |
| 09 | `supabase/migrations/20261208010450_approval_and_delivery_runtime_functions.sql` | `539d5e456545891356cadab79aa6975e1f7b3d3a16146d213dd834a03d6e237e` |
| 10 | `supabase/migrations/20261208010500_reporting_function_privileges.sql` | `abe7dc89a2aa1ad35e731ab05a5d66bb953e59c8e646aa6620d89d37b4eb0043` |
| 11 | `supabase/migrations/20261208010600_profile_email_and_approval_history_hardening.sql` | `1e0c82420c3ab568aa935cc24e34ec9a864e8222cf5c4b9f65e736779fe96e4a` |
| 12 | `supabase/migrations/20261208010700_auth_schema_usage.sql` | `d4e01fbfe8d5c72a7aceadbbc1e7a876fafc436065ff2118d25eaabd7ce0cfe3` |
| 13 | `supabase/migrations/20261208010800_jwt_actor_helper.sql` | `2d430d4a0ac9ce05f9ec012fbe5fb9c7d60dd7edf5c5f66d377f14646e7f3372` |
| 14 | `supabase/migrations/20261208010900_admin_worker_role_testability.sql` | `d4798f82dc5a167ef5e2a2ccd71578b0ddae89e407eda651773d94bab9843bc7` |
| 15 | `supabase/migrations/20261208011000_expired_claim_retry_backoff.sql` | `a215f92f91ce2ee86b485422e0a910c68cb36f6b5226c0118dd09187b9d49761` |
| 16 | `supabase/migrations/20261208011100_enqueue_period_touched_row_count.sql` | `827644733665f0c375251adda8b69f58b3f8d318d53601f519db690a5bf7d18d` |
