-- Retention deletes refresh tokens long after they expired. Each deleted row is checked against the
-- parent_token_id foreign key, which had no index (a scan of the table per row), and the batch is chosen
-- by expiry. Expand-only: two new indexes, nothing else changes; an older image is unaffected.
--
-- Not CONCURRENTLY, as in notification-service V17/V19: CREATE INDEX CONCURRENTLY cannot run in Flyway's
-- migration transaction. The build holds a SHARE lock on refresh_tokens, which blocks every login and refresh
-- (they write the table) but not reads, for as long as it takes: measured at about 1.9 s for both indexes
-- on 1,000,000 synthetic rows (PR #935). Check the row count of refresh_tokens before the release.
--
-- lock_timeout bounds the wait for the SHARE lock behind a long writer: the migration fails and the service
-- does not start, instead of logins queueing behind it. set_config(..., true) is SET LOCAL as a function: it
-- ends with Flyway's migration transaction, and it stays silent where a file is run without a transaction.
--
-- IF NOT EXISTS lets an operator create the same indexes CONCURRENTLY before a deploy, should the table be
-- large. It accepts any index of those names, so the DO block refuses one that cannot serve: INVALID or not
-- ready, as a failed CREATE INDEX CONCURRENTLY leaves it, or defined in any other way. Drop it and deploy again.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_parent_token ON refresh_tokens (parent_token_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at ON refresh_tokens (expires_at);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_refresh_tokens_parent_token')
          AND i.indrelid = to_regclass('refresh_tokens')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON refresh_tokens USING ')
              = 'CREATE INDEX idx_refresh_tokens_parent_token ON refresh_tokens USING btree (parent_token_id)'
    ) THEN
        RAISE EXCEPTION 'idx_refresh_tokens_parent_token is not a valid btree index on refresh_tokens (parent_token_id): drop it and deploy again';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_refresh_tokens_expires_at')
          AND i.indrelid = to_regclass('refresh_tokens')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON refresh_tokens USING ')
              = 'CREATE INDEX idx_refresh_tokens_expires_at ON refresh_tokens USING btree (expires_at)'
    ) THEN
        RAISE EXCEPTION 'idx_refresh_tokens_expires_at is not a valid btree index on refresh_tokens (expires_at): drop it and deploy again';
    END IF;
END
$$;
