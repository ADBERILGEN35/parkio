-- One row per spot a moderator rejected, so the owner penalty is applied once per spot and only
-- for a rejection parking-service actually applied. `owner_user_id` is the owner named by
-- moderation-service's ParkingSpotRejectedByModerator (null until such an event arrives),
-- `applied_at` is set by parking-service's ParkingSpotRejectionApplied (source MODERATOR), and
-- `penalised_at` marks the penalty as done. Account erasure deletes the owner's rows; every row
-- is deleted after the inbox retention plus a margin (SpotRejectionPenaltyHousekeeping).
-- Additive: the previous image never reads or writes these tables.
CREATE TABLE IF NOT EXISTS spot_rejection_penalties (
    parking_spot_id       UUID        NOT NULL,
    owner_user_id         UUID,
    moderator_rejected_at TIMESTAMPTZ,
    applied_at            TIMESTAMPTZ,
    penalised_at          TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_spot_rejection_penalties PRIMARY KEY (parking_spot_id)
);

CREATE INDEX IF NOT EXISTS idx_spot_rejection_penalties_owner
    ON spot_rejection_penalties (owner_user_id);

CREATE INDEX IF NOT EXISTS idx_spot_rejection_penalties_created
    ON spot_rejection_penalties (created_at);

-- The occurredAt of the earliest event of a type this service has consumed: tells the consumer
-- from which moment a producer release is known to be running.
CREATE TABLE IF NOT EXISTS event_producer_milestones (
    milestone         VARCHAR(64) NOT NULL,
    first_occurred_at TIMESTAMPTZ NOT NULL,
    recorded_at       TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_event_producer_milestones PRIMARY KEY (milestone)
);
