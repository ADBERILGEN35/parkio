-- One index for the trust job, and eleven indexes that no query needs. No rows change here.
--
-- 1. The trust job read every outcome of the retention period (a year) at every tick, to see that nearly all of
-- them have their ledger row. It now reads on from the first outcome it has not settled, in the order they were
-- stored, and every index on outcome_history so far leads with another column.
--
-- 2. Every write of a table keeps all of its indexes up to date. These serve no query, or one that another index
-- serves as well:
--   * idx_parking_spots_location: the searches ask for live spots only, idx_parking_spots_location_live (V54).
--   * idx_parking_spots_activated_at, _review_sla_breached, _rejection_reason_code, _last_ai_policy_version:
--     nothing looks a spot up by them, except the operator's one-off policy reset, which reads the open spots.
--   * idx_parking_spot_verifications_spot: uq_parking_spot_verifications_spot_user begins with the spot.
--   * idx_outbox_events_unpublished: the relay, its gauges and the purges have partial indexes (V12, V13, V53).
--   * uq_idempotency_scope: uq_idempotency_user_method_key is the stricter rule, and the one the insert names.
--   * idx_parking_sessions_location: no query looks for sessions by place.
--   * idx_trust_ledger_policy: no query looks for ledger rows by version alone.
--   * idx_trust_snapshot_subject_domain: uq_trust_snapshot_subject_domain has the same three columns, one row each.
-- idx_outcome_history_cutoff stays: production reads through it.
--
-- Images before this release run unchanged against this schema, with the same plans; rolling back needs no step.
-- Plain CREATE INDEX, as V57: the build reads outcome_history once and blocks its inserts meanwhile. That table is
-- small (its cutoff index had 16 kB in production in December 2026), and only the outcome job writes there, never a
-- user request. A DROP INDEX waits for every open reader of its table, a running backup too: lock_timeout then fails
-- the migration, and the service tries again at its next start. set_config as in V51.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_outcome_history_created
    ON outcome_history (created_at, id);

DROP INDEX IF EXISTS idx_parking_spots_location;
DROP INDEX IF EXISTS idx_parking_spots_activated_at;
DROP INDEX IF EXISTS idx_parking_spots_review_sla_breached;
DROP INDEX IF EXISTS idx_parking_spots_rejection_reason_code;
DROP INDEX IF EXISTS idx_parking_spots_last_ai_policy_version;
DROP INDEX IF EXISTS idx_parking_spot_verifications_spot;
DROP INDEX IF EXISTS idx_outbox_events_unpublished;
ALTER TABLE idempotency_records DROP CONSTRAINT IF EXISTS uq_idempotency_scope;
DROP INDEX IF EXISTS idx_parking_sessions_location;
DROP INDEX IF EXISTS idx_trust_ledger_policy;
DROP INDEX IF EXISTS idx_trust_snapshot_subject_domain;
