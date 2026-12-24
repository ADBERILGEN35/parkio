-- idx_outbox_events_unpublished (published, occurred_at): the relay, the gauges and the clean-up read the partial
-- indexes of the later migrations, so every event wrote this one for nobody. The previous image runs the same queries
-- on the indexes that stay, so a step back needs nothing here.
--
-- A drop reads no rows, whatever the size of the table, but takes an exclusive lock for a moment: lock_timeout bounds
-- the wait for it. The migration then fails and the service does not start, instead of every later query queueing
-- behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_outbox_events_unpublished;
