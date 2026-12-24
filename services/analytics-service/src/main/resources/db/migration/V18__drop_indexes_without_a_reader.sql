-- Three indexes that every write kept up to date and no query needs:
-- - idx_analytics_events_metric (metric_type, occurred_at): the events are read by their source event, by user and by
--   age, never by metric; the figures come from the daily rows.
-- - idx_daily_analytics_snapshots_date (snapshot_date) and idx_user_analytics_snapshots_user (user_id): the first
--   columns of the unique indexes uq_daily_analytics_snapshots (V2) and uq_user_analytics_snapshots (V3).
-- idx_outbox_events_unpublished stays: here (V10) it is the index of the relay.
-- The previous image runs the same queries on the indexes that stay, so a step back needs nothing here.
--
-- A drop reads no rows, whatever the size of the table, but takes an exclusive lock for a moment: lock_timeout bounds
-- the wait for it. The migration then fails and the service does not start, instead of every later query queueing
-- behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_analytics_events_metric;
DROP INDEX IF EXISTS idx_daily_analytics_snapshots_date;
DROP INDEX IF EXISTS idx_user_analytics_snapshots_user;
