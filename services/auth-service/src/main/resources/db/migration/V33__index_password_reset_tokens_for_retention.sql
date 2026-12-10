-- AUTHAPI-14: retention deletes password-reset links by expiry, oldest first, one batch per run. The only index
-- on expires_at was partial (unused links), so the batch would scan the table. Expand-only: one index, nothing
-- else changes; an older image is unaffected.
--
-- Not CONCURRENTLY (Flyway's migration transaction), as V30: the build holds a SHARE lock on
-- password_reset_tokens, which blocks issuing and using reset links (not reads) for as long as it takes. The
-- table holds one row per reset request and is small. lock_timeout makes the migration fail, and the service not
-- start, instead of queueing resets behind a long writer.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires_at ON password_reset_tokens (expires_at);
