-- Every account erasure now looks for spots the person rejected, and almost no account has any. Without an index it
-- reads the whole table each time. Partial: only spots a moderator rejected are in it.
--
-- Additive: one index. Images before this release do not use it; rolling back needs no step. The build blocks
-- writes to parking_spots while it reads the table once (sharing a spot waits that long); lock_timeout bounds
-- the wait for its lock: the migration fails and the service tries again at its next start.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_parking_spots_rejected_by
    ON parking_spots (rejected_by)
    WHERE rejected_by IS NOT NULL;
