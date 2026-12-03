-- Creators can take back a client that hasn't been reviewed yet (a typo, the wrong client). The server removes it
-- with one guarded statement (own row, still Pending), so the service role needs delete on the table.
grant select, delete on public.gig_task_submissions to service_role;
