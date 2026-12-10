-- D-P1 (NOTIF-07): notifications are removed 90 days after they were created, with their delivery attempts, and
-- finished delivery attempts 30 days after (NotificationRetentionJob, DeliveryAttemptRetentionJob). Each batch takes
-- the oldest rows past the period; without an index on the age the count and every batch would read the whole
-- table. These two indexes let them read only the rows past the period.
--
-- Expand-only: two new indexes, nothing else changes. Each insert of a notification or an attempt now also writes
-- one more index entry.
--
-- Not CONCURRENTLY, for the reasons V17 gives: CREATE INDEX CONCURRENTLY cannot run in Flyway's migration
-- transaction, and a failed build leaves an INVALID index to drop by hand. Both tables hold every notification and
-- attempt ever created until the jobs run, so the builds take longer than V20's, under SHARE locks that hold back
-- new notifications, attempts and mark-read until they are done, but not reads. Where the tables are large, an
-- operator creates the same indexes CONCURRENTLY before the deploy; IF NOT EXISTS keeps them.
--
-- lock_timeout bounds the wait for each SHARE lock behind a long writer: the migration fails and the service does
-- not start, instead of new notifications queueing behind it. set_config(..., true) is SET LOCAL as a function
-- (see V19).
--
-- IF NOT EXISTS accepts any index of those names, so the DO block then refuses one that cannot serve: INVALID or
-- not ready, or defined in any other way. Drop such an index and deploy again.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_notifications_created_at
    ON notifications (created_at);

CREATE INDEX IF NOT EXISTS idx_nda_created_at
    ON notification_delivery_attempts (created_at);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_notifications_created_at')
          AND i.indrelid = to_regclass('notifications')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON notifications USING ')
              = 'CREATE INDEX idx_notifications_created_at ON notifications USING btree (created_at)'
    ) THEN
        RAISE EXCEPTION 'idx_notifications_created_at is not a valid btree index on notifications (created_at): drop it and deploy again';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_nda_created_at')
          AND i.indrelid = to_regclass('notification_delivery_attempts')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON notification_delivery_attempts USING ')
              = 'CREATE INDEX idx_nda_created_at ON notification_delivery_attempts USING btree (created_at)'
    ) THEN
        RAISE EXCEPTION 'idx_nda_created_at is not a valid btree index on notification_delivery_attempts (created_at): drop it and deploy again';
    END IF;
END
$$;
