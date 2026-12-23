-- The clean-up (RetentionCleanupJob) deletes handled inbox rows in batches, oldest first; without an index on their
-- age every batch reads and sorts the whole table. Expand-only: one new index. The previous image runs the same
-- statement and only gets faster.
--
-- Not CONCURRENTLY, which cannot run in Flyway's migration transaction: the build holds a SHARE lock that holds back
-- new inbox rows until it is done, but not reads. The table holds at most the rows of the retention (30 days) and
-- any backlog. lock_timeout bounds the wait for the lock: the migration fails and the service does not start,
-- instead of consumers queueing behind it. The outbox has a migration of its own (V26), so that no transaction holds
-- one of the two locks while it waits for the other.
--
-- IF NOT EXISTS keeps an index an operator created CONCURRENTLY before the deploy. It accepts any index of that name,
-- so the DO block refuses one that cannot serve: INVALID, not ready or defined in any other way.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_inbox_events_processed_at ON inbox_events (processed_at);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_inbox_events_processed_at')
          AND i.indrelid = to_regclass('inbox_events')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON inbox_events USING ')
              = 'CREATE INDEX idx_inbox_events_processed_at ON inbox_events USING btree (processed_at)'
    ) THEN
        RAISE EXCEPTION 'idx_inbox_events_processed_at is not a valid btree index on inbox_events (processed_at): drop it and deploy again';
    END IF;
END
$$;
