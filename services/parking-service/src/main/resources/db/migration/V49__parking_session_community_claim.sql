-- A parking record started by claiming a community spot remembers that spot, so the claimer can still
-- open the spot they took, and cancelling the record inside the undo window re-opens it. Nothing else
-- stores who claimed a spot. The columns are nullable and stay empty for every existing row and for
-- records not started by a claim; no rows change here. Account erasure deletes a user's records, and
-- these columns with them.
--
-- The ADD COLUMNs only change the catalog (nullable, no default), under a short ACCESS EXCLUSIVE lock.
-- The plain CREATE INDEX (as V42 and V47: the repository has no CONCURRENTLY migration) holds a SHARE
-- lock on parking_sessions while it scans the table, so session writes wait for the build during the
-- service's start. lock_timeout bounds the wait for either lock behind an open write: the migration
-- fails and the service does not start, instead of every later session write queueing behind it.
-- set_config(..., true) is SET LOCAL as a function, as in V47: it ends with Flyway's transaction.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE parking_sessions
    ADD COLUMN IF NOT EXISTS community_spot_id UUID,
    -- Until when cancelling this record re-opens the spot: fixed when the claim is made, empty when
    -- the claim cannot be undone.
    ADD COLUMN IF NOT EXISTS claim_undo_until TIMESTAMPTZ,
    -- When cancelling this record re-opened the spot.
    ADD COLUMN IF NOT EXISTS claim_undone_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_parking_sessions_community_spot
    ON parking_sessions (community_spot_id, user_id)
    WHERE community_spot_id IS NOT NULL;
