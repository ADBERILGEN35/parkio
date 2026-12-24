-- The deletion of an account deletes its device tokens (AccountErasureHandler), and for each of them PostgreSQL checks
-- the foreign key fk_nda_device_token (V9): is there a delivery attempt left that names the token? No index held that
-- column, so every token read all delivery attempts, inside the deletion's transaction (DB-12).
--
-- Expand-only: one new partial index. An attempt without a token (SKIPPED: the user has none) has no entry, and the
-- key's check never asks for it. The previous image keeps the index up to date without knowing it.
--
-- Plain CREATE INDEX: it reads the table once, and new delivery attempts wait for that long. The table is bounded:
-- finished attempts are kept for 30 days once DeliveryAttemptRetentionJob deletes. Where it is large, an operator
-- creates the same index CONCURRENTLY before the deploy; IF NOT EXISTS keeps it. lock_timeout bounds the wait for the
-- lock behind an open write: the migration fails and the service does not start, instead of every later write queueing
-- behind it. set_config(..., true) is SET LOCAL as a function: it ends with this migration.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_nda_device_token
    ON notification_delivery_attempts (device_token_id) WHERE device_token_id IS NOT NULL;

-- IF NOT EXISTS accepts any index of that name, also the INVALID one that an interrupted CONCURRENTLY leaves.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_nda_device_token')
          AND i.indrelid = to_regclass('notification_delivery_attempts')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON notification_delivery_attempts USING ')
              = 'CREATE INDEX idx_nda_device_token ON notification_delivery_attempts USING btree (device_token_id) WHERE (device_token_id IS NOT NULL)'
    ) THEN
        RAISE EXCEPTION 'idx_nda_device_token is not a valid btree index on notification_delivery_attempts (device_token_id) WHERE device_token_id IS NOT NULL: drop it and deploy again';
    END IF;
END
$$;
