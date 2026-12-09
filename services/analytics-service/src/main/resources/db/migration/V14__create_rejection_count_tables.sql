-- The occurredAt of the earliest event of a type this service has consumed: tells the consumer
-- from which moment a producer release is known to be running. Additive: the previous image
-- never reads or writes this table.
CREATE TABLE IF NOT EXISTS event_producer_milestones (
    milestone         VARCHAR(64) NOT NULL,
    first_occurred_at TIMESTAMPTZ NOT NULL,
    recorded_at       TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_event_producer_milestones PRIMARY KEY (milestone)
);

-- Spots already counted as PARKING_REJECTED, whichever of the moderator decision and parking's
-- applied rejection counted first. Kept without a retention (one small row per rejected spot,
-- no user id), so a dead-letter redrive or a late decision never counts a spot twice.
CREATE TABLE IF NOT EXISTS spot_rejection_counts (
    parking_spot_id UUID        NOT NULL,
    counted_at      TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_spot_rejection_counts PRIMARY KEY (parking_spot_id)
);
