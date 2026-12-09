-- The retention job (RetentionCleanupJob) deletes expired rows in batches ordered by these columns;
-- without an index each batch scans and sorts the whole table. Additive: the previous image runs the
-- same statements and only gets faster.
CREATE INDEX IF NOT EXISTS idx_inbox_events_processed_at ON inbox_events (processed_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_published_created_at
    ON outbox_events (created_at) WHERE published = true;
