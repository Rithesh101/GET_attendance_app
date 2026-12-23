-- Follow-up authorization grant for the non-login leave RPC definer.
-- The Phase 4K.9 functions call auth.uid() to bind each request to its actor.
grant usage on schema auth to attendance_admin_api_owner;
grant execute on function auth.uid() to attendance_admin_api_owner;
