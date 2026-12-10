-- The retention job deletes analytics_events rows by the time they were stored (created_at), in batches
-- ordered by that column. The table's indexes (metric_type, occurred_at), (user_id) and the unique
-- source_event_id cannot serve that, so every batch and the dry-run count would scan the whole table.
-- Expand-only: one new index, nothing else changes; the previous image only inserts into this table and
-- is unaffected.
--
-- Not CONCURRENTLY, as in notification-service V17/V19 and auth-service V30: CREATE INDEX CONCURRENTLY
-- cannot run in Flyway's migration transaction. The build holds a SHARE lock on analytics_events (writes
-- wait, reads do not); during a deploy nothing else writes the table, because Flyway runs before the new
-- container's Kafka listeners start and the old container is already stopped. The cost is start-up time:
-- the build runs inside the service's health-check start period. The table has one row per user event
-- since launch: check its row count before the release, and where it is large create the same index
-- CONCURRENTLY beforehand; IF NOT EXISTS keeps it.
--
-- lock_timeout bounds the wait for the SHARE lock behind a long writer: the migration fails and the
-- service does not start, instead of piling up behind it. set_config(..., true) is SET LOCAL as a
-- function: it ends with Flyway's migration transaction, and it stays silent where a file is run without
-- a transaction (the restore-drill fixture applies the scripts with psql).
--
-- IF NOT EXISTS accepts any index of that name, so the DO block refuses one that cannot serve: INVALID or
-- not ready, as a failed or interrupted CREATE INDEX CONCURRENTLY leaves it, or defined in any other way.
-- Drop such an index and deploy again.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_analytics_events_created_at ON analytics_events (created_at);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_analytics_events_created_at')
          AND i.indrelid = to_regclass('analytics_events')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON analytics_events USING ')
              = 'CREATE INDEX idx_analytics_events_created_at ON analytics_events USING btree (created_at)'
    ) THEN
        RAISE EXCEPTION 'idx_analytics_events_created_at is not a valid btree index on analytics_events (created_at): drop it and deploy again';
    END IF;
END
$$;
