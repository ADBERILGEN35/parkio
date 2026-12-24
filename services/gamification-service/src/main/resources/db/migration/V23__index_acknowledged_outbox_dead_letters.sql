-- The gauge of the acknowledged dead letters counts rows that no index held: the partial ones cover the open dead
-- letters, so every count read the whole outbox. No rows change here, and the previous image keeps the index up to
-- date without knowing it. The key is the same as parking-service's (V53 there).
--
-- Plain CREATE INDEX: it reads outbox_events once, and new outbox rows wait for that long. The size of the table is
-- bounded: published rows are kept for seven days, beside the few dead letters. lock_timeout bounds the wait for the
-- lock behind an open write: the migration fails and the service does not start, instead of every later write
-- queueing behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_outbox_events_acknowledged_deadletter_age
    ON outbox_events ((COALESCE(acknowledged_at, created_at)))
    WHERE dead_lettered = true AND acknowledged_deadletter = true;
