-- A spot's photos are found by the spot: the spot-notes retention job (owner decision D-P1) keeps a spot's notes
-- while a case about one of its photos waits, and erasure closes the photo cases of an erased owner's spots.
-- media_spot_links is keyed by the photo, so each of those lookups read the whole table.
--
-- Expand-only: one new index, nothing else changes. It is not unique, so it cannot fail on existing data, and
-- the previous image, which never reads it, keeps working. media_spot_links holds one small row per photo that
-- ever had an AI result, so the build is short; it holds a SHARE lock that holds back new photo links until it is
-- done, but not reads. Not CONCURRENTLY, for the reasons V23 gives; lock_timeout bounds the wait for the lock, and
-- the DO block refuses an index of that name that cannot serve.
-- The expected text is PostgreSQL 16's output; the deployed postgres image is pinned by digest (16-alpine).
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_media_spot_links_spot ON media_spot_links (parking_spot_id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        WHERE i.indexrelid = to_regclass('idx_media_spot_links_spot')
          AND i.indrelid = to_regclass('media_spot_links')
          AND i.indisvalid
          AND i.indisready
          AND regexp_replace(pg_get_indexdef(i.indexrelid), ' ON \S+ USING ', ' ON media_spot_links USING ')
              = 'CREATE INDEX idx_media_spot_links_spot ON media_spot_links USING btree (parking_spot_id)'
    ) THEN
        RAISE EXCEPTION 'idx_media_spot_links_spot is not a valid btree index on media_spot_links (parking_spot_id) (found: %): drop it and deploy again',
            coalesce(pg_get_indexdef(to_regclass('idx_media_spot_links_spot')), 'none');
    END IF;
END
$$;
