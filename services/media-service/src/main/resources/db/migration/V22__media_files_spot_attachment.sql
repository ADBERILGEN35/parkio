-- Which parking spot uses a photo, learned from parkio.parking.spot (ParkingSpotCreated attaches,
-- ParkingSpotReviewFailed of the same spot releases), and the mark of the unattached-photo clean-up.
-- All nullable without a default: rows stored before this release carry no mark, and the clean-up
-- asks parking-service before it removes anything. The previous image does not map these columns
-- and keeps working; its updates leave them untouched.
--   attached_spot_id       spot that uses the photo now (null: none known)
--   attached_at            when that spot was created (orders attach and release events)
--   released_at            when the last spot that used it failed review
--   unattached_expired_at  set when the clean-up withdrew the photo (status DELETED); cleared when
--                          the photo is restored because parking-service still uses it
--   unattached_removal_started_at  set just before the clean-up deletes the stored objects: from then
--                          on the row is only ever removed, never restored (its objects may be gone)
-- lock_timeout bounds the wait for the ACCESS EXCLUSIVE lock behind a long writer: the migration fails
-- and the service retries at its next start instead of queueing every request behind the ALTER.
SELECT set_config('lock_timeout', '5s', true);
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS attached_spot_id UUID;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS attached_at TIMESTAMPTZ;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS unattached_expired_at TIMESTAMPTZ;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS unattached_removal_started_at TIMESTAMPTZ;

-- Candidates of the clean-up: ready photos no spot is known to use, oldest first.
CREATE INDEX IF NOT EXISTS idx_media_files_unattached_ready
    ON media_files (created_at, id)
    WHERE status = 'READY' AND attached_spot_id IS NULL;

-- Photos the clean-up withdrew and has not finished removing.
CREATE INDEX IF NOT EXISTS idx_media_files_unattached_expired
    ON media_files (unattached_expired_at)
    WHERE unattached_expired_at IS NOT NULL;
