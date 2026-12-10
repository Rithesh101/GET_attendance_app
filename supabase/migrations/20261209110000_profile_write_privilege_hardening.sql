-- Profile creation and removal must use the audited, server-side employee
-- administration workflow. Preserve SELECT and column-scoped UPDATE grants.
revoke insert, delete on table public.profiles from public, anon, authenticated;
