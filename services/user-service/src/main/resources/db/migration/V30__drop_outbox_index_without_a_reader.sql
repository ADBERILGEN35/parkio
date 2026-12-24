-- An index that every outbox write kept up to date and no query needs: idx_outbox_events_unpublished (published,
-- occurred_at) of V6. The relay, the gauges and the clean-up read the partial indexes of V11, V12, V26 and V29. The
-- previous image runs the same queries on those, so a step back needs nothing here.
--
-- A drop reads no rows, whatever the size of the table, but takes an exclusive lock for a moment: lock_timeout bounds
-- the wait for it. The migration then fails and the service does not start, instead of every later write queueing
-- behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration. The other index that goes
-- has a migration of its own (V31), so that no transaction holds one of the two locks while it waits for the other.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_outbox_events_unpublished;
