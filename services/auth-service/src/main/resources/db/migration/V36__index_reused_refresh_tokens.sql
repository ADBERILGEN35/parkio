-- The security page counts refresh tokens whose reuse was detected, and that count read the whole table. The
-- partial index holds only those few rows. In exchange the table loses an index nothing needs: V11 indexed
-- token_hash a second time, although uq_refresh_tokens_token_hash (V4) already does, so every login and refresh
-- wrote both. Indexes only: an older image runs unchanged on the result, and needs no rollback step.
--
-- Not CONCURRENTLY, and with a bounded wait for the lock, as in V30. The drop comes first and takes the table's
-- exclusive lock, which is held while the build reads the table once: logins and refreshes wait for that long. The
-- other order would raise a weaker lock to that one, and could deadlock with a login that runs at the same moment.
-- When another transaction holds the table for longer than 5 s the migration fails and the service does not start,
-- instead of logins queueing behind it; deploy again.
--
-- IF NOT EXISTS lets an operator create the index CONCURRENTLY before a deploy, should the table be large. It
-- accepts any index of that name, so the DO block refuses one that cannot serve: INVALID, not ready or defined in
-- any other way. Drop it and deploy again.
SELECT set_config('lock_timeout', '5s', true);

DROP INDEX IF EXISTS idx_refresh_tokens_token_hash;

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_reused ON refresh_tokens (id) WHERE reused_detected;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_refresh_tokens_reused')
          AND i.indrelid = to_regclass('refresh_tokens')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON refresh_tokens USING ')
              = 'CREATE INDEX idx_refresh_tokens_reused ON refresh_tokens USING btree (id) WHERE reused_detected'
    ) THEN
        RAISE EXCEPTION 'idx_refresh_tokens_reused is not a valid btree index on refresh_tokens (id) WHERE reused_detected: drop it and deploy again';
    END IF;
END
$$;
