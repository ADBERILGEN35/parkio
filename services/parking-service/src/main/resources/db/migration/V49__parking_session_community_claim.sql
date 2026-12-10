-- A parking record started by claiming a community spot remembers that spot, so the claimer can still
-- open the spot they took, and cancelling the record inside the undo window re-opens it. Nothing else
-- stores who claimed a spot. The columns are nullable and stay empty for every existing row and for
-- records not started by a claim; no rows change here. Account erasure deletes a user's records, and
-- these columns with them.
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
