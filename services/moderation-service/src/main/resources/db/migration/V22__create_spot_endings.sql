-- A published spot that ended in parking-service while it lived (ParkingSpotExpired,
-- ParkingSpotMarkedFilled, ParkingSpotClaimed). A report case about it is NOT closed: it stays
-- decidable, and staff see on the case that the spot has ended (spotEndedAt, spotEndReason).
-- reason: EXPIRED, FILLED, CLAIMED, or parking-service's own expiry reason when it sends one
-- (for example OWNER_SUSPENDED). The first end of a spot is kept; an undone claim removes its row.
-- parking_spot_id is an external reference (no cross-service FK, ai-context/03). No user ids:
-- account erasure has nothing to rewrite here. Additive; older images never read it.
CREATE TABLE IF NOT EXISTS spot_endings (
    parking_spot_id UUID        NOT NULL,
    reason          VARCHAR(64) NOT NULL,
    ended_at        TIMESTAMPTZ NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_spot_endings PRIMARY KEY (parking_spot_id)
);
