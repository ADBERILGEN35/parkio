-- Retention deletes refresh tokens long after they expired. Each deleted row is checked against the
-- parent_token_id foreign key, which had no index (a scan of the table per row), and the batch is chosen
-- by expiry. Additive only; an older image is unaffected.
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_parent_token ON refresh_tokens (parent_token_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires_at ON refresh_tokens (expires_at);
