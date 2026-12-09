-- A create looks up whether a spot already uses its photo, while it holds that photo's lock.
-- Without an index that lookup reads every spot. Spots whose owner was erased keep no photo and
-- are left out. No rows change here. The build blocks writes to parking_spots while it runs,
-- which is short at the table's current size.
CREATE INDEX IF NOT EXISTS idx_parking_spots_media_id
    ON parking_spots (media_id)
    WHERE media_id IS NOT NULL;
