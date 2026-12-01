-- The apps' unread badges count with GET /api/v1/notifications/me/unread-count:
--   SELECT count(*) FROM notifications WHERE user_id = ? AND status <> 'READ'
-- The table's only index on user_id, idx_notifications_user (user_id, created_at DESC), finds the user's rows but
-- not their status, so the count would read each of them from the table. Notifications have no retention, so that
-- is the user's whole history. With status in the index, the count is an index-only scan of the user's entries.
--
-- Expand-only: one new index, nothing else changes. It is not unique. Mark-read changes status, which is now
-- indexed, so that UPDATE is no longer HOT: it adds an entry to each index of the table, for one row per tap.
--
-- Not CONCURRENTLY, for the reasons V17 gives: CREATE INDEX CONCURRENTLY cannot run in Flyway's migration
-- transaction, and a failed build leaves an INVALID index to drop by hand. notifications holds one row per
-- notification ever created, so the build takes longer than V17's, under a SHARE lock that holds back new
-- notifications and mark-read until it is done, but not reads. Where the table is large, an operator creates
-- the same index CONCURRENTLY before the deploy; IF NOT EXISTS keeps it.
--
-- lock_timeout bounds the wait for the SHARE lock behind a long writer: the migration fails and the service
-- does not start, instead of new notifications queueing behind it. set_config(..., true) is SET LOCAL as a
-- function: it ends with Flyway's migration transaction, and it stays silent where a file is run without
-- a transaction (the restore-drill fixture applies the scripts with psql).
--
-- IF NOT EXISTS accepts any index of that name, so the DO block then refuses one that cannot serve: INVALID or
-- not ready, as a failed or interrupted CREATE INDEX CONCURRENTLY leaves it, or defined in any other way. Drop
-- such an index and deploy again.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_notifications_user_status
    ON notifications (user_id, status);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_notifications_user_status')
          AND i.indrelid = to_regclass('notifications')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON notifications USING ')
              = 'CREATE INDEX idx_notifications_user_status ON notifications USING btree (user_id, status)'
    ) THEN
        RAISE EXCEPTION 'idx_notifications_user_status is not a valid btree index on notifications (user_id, status): drop it and deploy again';
    END IF;
END
$$;
