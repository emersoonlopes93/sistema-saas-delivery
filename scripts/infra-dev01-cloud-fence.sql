-- PREPARED ONLY. Run in one dedicated psql session during the specifically
-- authorized window, after routing webhooks to the independent inbox and draining
-- all official/preview writers. This does NOT fence Cloud object-store I/O or DDL.
-- Managed service suspension is a separate prerequisite; never claim GO from this alone.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL idle_in_transaction_session_timeout = '20min';
-- Capture all tables in relevant schemas, including new ones. Abort instead of
-- silently omitting a table where the operator cannot obtain the required lock.
SELECT format('LOCK TABLE %I.%I IN SHARE MODE;', n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','auth','storage','supabase_migrations')
AND c.relkind IN ('r','p') ORDER BY n.nspname,c.relname
\gexec
SELECT pg_export_snapshot() AS final_snapshot, pg_backend_pid() AS fence_pid,
       clock_timestamp() AS fence_acquired_at;
-- Export using pg_dump --snapshot=<final_snapshot> while this session remains
-- alive. Test negative writes from existing/new clients and privileged roles.
-- A disconnected/timed-out session INVALIDATES the fence and the final export.
\prompt 'After export, validation and explicit release authorization, type release: ' release
SELECT :'release' = 'release' AS release_authorized \gset
\if :release_authorized
-- Release is rollback: no data or persistent schema changes made by this script.
ROLLBACK;
\else
\warn FENCE_INVALIDATED: unauthorized release input; discard the final export.
\quit 3
\endif
