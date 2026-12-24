-- Two indexes that every write kept up to date and no query needs:
-- - idx_outbox_events_unpublished (published, occurred_at): the relay, the gauges and the clean-up read the partial
--   indexes of V11, V12, V26 and V27.
-- - idx_user_violations_user_erasure (user_id): the first column of idx_user_violations_user (V4), which serves the
--   deletion of an account instead.
-- The previous image runs the same queries on the indexes that stay, so a step back needs nothing here.
--
-- A drop reads no rows, whatever the size of the table, but takes an exclusive lock for a moment: lock_timeout bounds
-- the wait for it, as in V25.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_outbox_events_unpublished;
DROP INDEX IF EXISTS idx_user_violations_user_erasure;
