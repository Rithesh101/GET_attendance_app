-- Local and trusted database administrators can assume the restricted worker
-- role for operational checks; the worker still inherits no app table access.
grant report_worker to postgres with set true;
