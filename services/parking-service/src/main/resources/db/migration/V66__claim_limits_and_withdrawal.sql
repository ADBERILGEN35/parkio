-- 1. One row per claim of a community spot. An account may claim only so many spots in an hour and in a day, and a
-- spot it gave back is not claimed by it again. The parking records cannot answer that: people may delete them.
-- The id is that of the claim's parking record; no foreign key, because the row outlives the record. Rows are
-- deleted two days after the claim (RetentionCleanupJob) and with the account.
--
-- Additive. An image before this release neither reads nor writes the table: while one runs, claims are not
-- counted. The claims of the last day are copied from the parking records that still exist, so the limits hold
-- from the first request on. The copy reads parking_sessions once; reads and writes of it go on meanwhile.
--
-- 2. Why a spot ended before its time: WITHDRAWN_BY_OWNER when its owner took it back, empty for every other
-- end. The status stays EXPIRED, because installed apps cannot show a status they do not know. An image before
-- this release neither reads nor writes the column and shows such a spot as expired. Last in the file: adding
-- it takes the table's exclusive lock, for a moment only (a change of the catalog, no rewrite).
SELECT set_config('lock_timeout', '5s', true);

CREATE TABLE IF NOT EXISTS parking_spot_claims (
    id            UUID        PRIMARY KEY,
    user_id       UUID        NOT NULL,
    spot_id       UUID        NOT NULL,
    claimed_at    TIMESTAMPTZ NOT NULL,
    -- When the claim was taken back and the spot was free again; empty for a claim that was kept.
    given_back_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_parking_spot_claims_user
    ON parking_spot_claims (user_id, claimed_at);

CREATE INDEX IF NOT EXISTS idx_parking_spot_claims_claimed_at
    ON parking_spot_claims (claimed_at);

INSERT INTO parking_spot_claims (id, user_id, spot_id, claimed_at, given_back_at)
SELECT id, user_id, community_spot_id, started_at, claim_undone_at
FROM parking_sessions
WHERE community_spot_id IS NOT NULL
  AND started_at > now() - INTERVAL '1 day'
ON CONFLICT (id) DO NOTHING;

ALTER TABLE parking_spots ADD COLUMN IF NOT EXISTS end_reason VARCHAR(32);
