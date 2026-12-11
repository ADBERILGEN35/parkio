-- Indexes for the hourly transport purge and for the spot gauges. No rows change here.
--
-- The inbox purge deletes the oldest processed rows; with only the primary key it read and sorted the
-- whole table every run. The outbox purge deletes the oldest published rows by created_at, and the
-- dead-letter purge the acknowledged dead letters acknowledged longest ago (by created_at when a row has
-- no acknowledgement time); the only older index leads with published and is ordered by occurred_at.
-- The acknowledged dead-letter index also serves that gauge's count. The
-- last index serves the invariant gauge of spots that expired without ever being published, which must
-- stay at zero rows, so the index stays empty while the count no longer reads every expired spot.
--
-- Plain CREATE INDEX, as V47: the repository has no CONCURRENTLY migration. Each build blocks writes to
-- its table while it reads it once: outbox_events and inbox_events keep 7 and 30 days, and the
-- parking_spots build is short at the table's size (V45 built an index over it the same way).
-- lock_timeout bounds the wait for each SHARE lock behind an open write: the migration fails and the
-- service does not start, instead of every later write queueing behind a waiting CREATE INDEX.
-- set_config(..., true) is SET LOCAL as a function: it ends with Flyway's migration transaction.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_inbox_events_processed_at
    ON inbox_events (processed_at);

CREATE INDEX IF NOT EXISTS idx_outbox_events_published_created
    ON outbox_events (created_at)
    WHERE published = true;

CREATE INDEX IF NOT EXISTS idx_outbox_events_acknowledged_deadletter_age
    ON outbox_events ((COALESCE(acknowledged_at, created_at)))
    WHERE dead_lettered = true AND acknowledged_deadletter = true;

CREATE INDEX IF NOT EXISTS idx_parking_spots_expired_never_activated
    ON parking_spots (id)
    WHERE status = 'EXPIRED' AND activated_at IS NULL;
