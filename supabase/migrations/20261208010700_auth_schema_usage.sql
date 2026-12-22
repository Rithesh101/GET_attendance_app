-- Reassert only the schemas needed by reporting functions. Auth remains
-- inaccessible to the definer role; current_actor_id reads the JWT subject.
grant usage on schema public, extensions to report_api_owner;
