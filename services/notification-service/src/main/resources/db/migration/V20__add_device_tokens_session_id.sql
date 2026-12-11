-- C23 (MAUTH-12): an ended sign-in session stops the pushes of the device it ran on. A registration records the
-- session it came from (the gateway's X-Parkio-Session-Id: the refresh-token family the access token belongs to);
-- on auth-service's UserSessionsRevoked the user's tokens of the ended session are deactivated.
--
-- Expand-only: a nullable column without a default, which is a catalog change and does not rewrite the table, and
-- one index. Rows registered before this release, and registrations that name no session, keep NULL; an older
-- image does not map the column and leaves it alone.
--
-- The index serves lookups of a user's tokens, by user alone and by user and session. Not CONCURRENTLY, for the
-- reasons V17 gives: device_tokens holds a few rows per user, so the build is short.
--
-- lock_timeout bounds the wait for ALTER TABLE's ACCESS EXCLUSIVE lock and the index's SHARE lock behind a long
-- transaction: the migration fails and the service does not start, instead of registrations and pushes queueing
-- behind it. set_config(..., true) is SET LOCAL as a function (see V19).
--
-- IF NOT EXISTS accepts any column and index of those names, so the DO block then refuses ones that cannot serve:
-- a column of another type, or an index that is INVALID, not ready or defined in any other way. Drop such an
-- index and deploy again.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS session_id UUID NULL;

CREATE INDEX IF NOT EXISTS idx_device_tokens_user_session
    ON device_tokens (user_id, session_id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'device_tokens'
          AND column_name = 'session_id'
          AND data_type = 'uuid'
          AND is_nullable = 'YES'
    ) THEN
        RAISE EXCEPTION 'device_tokens.session_id is not a nullable uuid column: drop it and deploy again';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_device_tokens_user_session')
          AND i.indrelid = to_regclass('device_tokens')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON device_tokens USING ')
              = 'CREATE INDEX idx_device_tokens_user_session ON device_tokens USING btree (user_id, session_id)'
    ) THEN
        RAISE EXCEPTION 'idx_device_tokens_user_session is not a valid btree index on device_tokens (user_id, session_id): drop it and deploy again';
    END IF;
END
$$;
