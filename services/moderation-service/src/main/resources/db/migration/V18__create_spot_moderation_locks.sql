-- #814: one row per spot whose moderation a use case serialized. A use case that opens, moves,
-- decides or expires a case about a spot locks the spot's row (SELECT ... FOR UPDATE) inside its
-- transaction first. So under READ COMMITTED a spot's review failure and an AI result, community
-- signal, report or decision about the spot never interleave: without the lock, an AI result could
-- open a case the concurrent failure handler cannot see yet, left open on a spot that takes no
-- decision. A row only ever serves as the lock and is never updated.
-- parking_spot_id is an external reference (no cross-service FK, ai-context/03). No user ids:
-- account erasure has nothing to rewrite here. Forward-only.
CREATE TABLE spot_moderation_locks (
    parking_spot_id UUID        NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_spot_moderation_locks PRIMARY KEY (parking_spot_id)
);
