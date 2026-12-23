-- The clean-up (RetentionCleanupJob) deletes published outbox rows in batches, oldest first; none of the indexes of
-- outbox_events starts with their age. Expand-only: one new partial index, which holds published rows only and which
-- the previous image keeps up to date without knowing it. Lock, timeout and the refusal of an index that cannot
-- serve: as in V24; here new outbox rows wait for the build.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_outbox_events_published_created_at
    ON outbox_events (created_at) WHERE published = true;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_outbox_events_published_created_at')
          AND i.indrelid = to_regclass('outbox_events')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON outbox_events USING ')
              = 'CREATE INDEX idx_outbox_events_published_created_at ON outbox_events USING btree (created_at) WHERE (published = true)'
    ) THEN
        RAISE EXCEPTION 'idx_outbox_events_published_created_at is not a valid btree index on outbox_events (created_at) WHERE published = true: drop it and deploy again';
    END IF;
END
$$;
