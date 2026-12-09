-- Key of the small copy stored beside each new photo for lists and previews. Nullable and without
-- a default: rows stored before it, and photos no larger than the copy, keep NULL and serve the
-- original. The previous image does not map the column and keeps working.
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS small_object_key VARCHAR(512);
