-- #814: parking-service fails a spot that is still pending at max-publishable-age (or whose AI
-- retries ran out) and emits ParkingSpotReviewFailed. The spot is then never published and
-- parking-service ignores any moderator decision about it. moderation-service records the failure
-- so it refuses later decisions on the spot (409 CASE_EXPIRED) and opens no new case for it; the
-- spot's open case is closed as EXPIRED. The first record of a spot is kept.
-- parking_spot_id is an external reference (no cross-service FK, ai-context/03). No user ids:
-- account erasure has nothing to rewrite here. Forward-only.
CREATE TABLE spot_review_failures (
    parking_spot_id UUID        NOT NULL,
    reason          VARCHAR(64) NOT NULL,
    failed_at       TIMESTAMPTZ NOT NULL,
    recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_spot_review_failures PRIMARY KEY (parking_spot_id)
);

-- An EXPIRED case keeps parking-service's reason, so a moderator sees why it closed without a
-- decision. Null for every other case. moderation_cases.status (VARCHAR(16), no CHECK) takes the
-- new EXPIRED value as it is.
ALTER TABLE moderation_cases ADD COLUMN expiry_reason VARCHAR(64);
