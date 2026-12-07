-- #841: who owns each spot, from parking-service's ParkingSpotCreated, so that the owner's account
-- erasure finds the owner's spots. parking-service ends an erased owner's open spots in its own
-- erasure and publishes no event (#816); a case an AI result or a report opened about such a spot
-- carries no owner id (moderation_cases.owner_user_id is set only from a community rejection or
-- verification, and it is whom ParkingSpotRejectedByModerator penalises), so without this table
-- the erasure could not find those cases and they would stay open.
-- created_at is the event's occurredAt, the spot's creation, never this database's clock (no
-- DEFAULT): rows erasure writes elsewhere are stamped from it and must not carry the erasure time.
-- parking_spot_id is an external reference (no cross-service FK, ai-context/03). The first row of
-- a spot is kept. User-keyed: account erasure deletes the owner's rows once it has used them, and a
-- ParkingSpotCreated arriving after its owner's erasure writes none (PRIV-001). Spots created
-- before this migration have no row; nothing is backfilled (spot moderation runbook). Forward-only.
CREATE TABLE spot_owners (
    parking_spot_id UUID        NOT NULL,
    owner_user_id   UUID        NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_spot_owners PRIMARY KEY (parking_spot_id)
);

CREATE INDEX idx_spot_owners_owner ON spot_owners (owner_user_id);
