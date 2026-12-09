-- The daily upload limit counts an account's uploads of the last 24 hours on every upload.
-- With created_at in the index that count is one index range scan per upload.
CREATE INDEX IF NOT EXISTS idx_media_files_owner_created_at
    ON media_files (owner_user_id, created_at);
