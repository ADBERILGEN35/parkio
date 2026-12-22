-- When parking-service deleted the spot a photo belonged to (ParkingSpotDeleted on parkio.parking.spot).
-- The clean-up takes such a photo at its next run: it asks parking-service whether another spot uses it,
-- withdraws it and removes it after the removal grace. Nullable without a default: no stored row changes. The
-- previous image does not map the column and keeps working; its updates leave it untouched.
-- lock_timeout as in V22; the lock of the ALTER is held while the index is built, so reads of media_files wait
-- for that one scan too.
SELECT set_config('lock_timeout', '5s', true);
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS spot_deleted_at TIMESTAMPTZ;

-- Photos whose spot was deleted and that the clean-up has not withdrawn yet: normally none.
CREATE INDEX IF NOT EXISTS idx_media_files_spot_deleted
    ON media_files (spot_deleted_at, id)
    WHERE spot_deleted_at IS NOT NULL AND status = 'READY';
