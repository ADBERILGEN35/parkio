-- The ended-spot retention looks for spots that ended longest ago, every hour. Without an index it reads and
-- sorts the whole table each time. Partial: open spots change often and are never looked for here, so their
-- updates do not touch it.
--
-- Additive: one index. Images before this release do not use it; rolling back needs no step. The build blocks
-- writes to parking_spots while it reads the table once (sharing a spot waits that long); lock_timeout bounds
-- the wait for its lock: the migration fails and the service tries again at its next start.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_parking_spots_ended
    ON parking_spots (updated_at, id)
    WHERE status IN ('FILLED', 'EXPIRED', 'REJECTED', 'REVIEW_FAILED');
