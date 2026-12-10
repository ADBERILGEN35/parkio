-- Refunds and the trust ledger. A refund is a new ledger row that gives back what one earlier
-- row changed: same source type, opposite direction, the amount that row actually applied, and
-- `reverses_transaction_id` naming it (at most one refund per row). `related_case_id` names the
-- moderation case of a penalty decided on a case, so an accepted appeal finds it.
-- Additive: both columns are nullable and every existing row keeps NULL, so the partial unique
-- index cannot be violated by old rows. The previous image neither reads nor writes them and
-- shows a refund row as an ordinary entry of its source type.
--
-- The three indexes on point_transactions are built without CONCURRENTLY, as in auth-service V30 and
-- notification-service V17/V19: CREATE INDEX CONCURRENTLY cannot run in Flyway's migration
-- transaction. Each build holds a SHARE lock on point_transactions, which blocks point changes (the
-- consumers' writes) but not reads, for one scan of the table. The ledger holds one row per point
-- change of a small user base on one host, so this is seconds at most; check its row count before
-- the release. lock_timeout bounds the wait for the lock behind a long writer: the migration fails
-- and the service does not start, instead of consumers queueing behind it. IF NOT EXISTS lets an
-- operator create the same indexes CONCURRENTLY before a deploy should the table ever be large
-- (drop an INVALID one left by a failed concurrent build first). The two ADD COLUMNs are nullable
-- without a default, so they change only the catalogue.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE point_transactions ADD COLUMN IF NOT EXISTS related_case_id UUID;
ALTER TABLE point_transactions ADD COLUMN IF NOT EXISTS reverses_transaction_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS uq_point_transactions_reverses
    ON point_transactions (reverses_transaction_id) WHERE reverses_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_point_transactions_case
    ON point_transactions (related_case_id) WHERE related_case_id IS NOT NULL;

-- Refund rows carry the event that caused them, so a redelivery of that event after its inbox
-- row was deleted finds that it was already handled.
CREATE INDEX IF NOT EXISTS idx_point_transactions_refund_event
    ON point_transactions (related_event_id) WHERE reverses_transaction_id IS NOT NULL;

-- One row per trust change from this release on, written in the transaction that changes
-- `trust_scores`. `idempotency_key` makes a redelivered change a no-op beyond the inbox window;
-- `delta_applied` is the change after clamping to 0..100 (0 when the clamp absorbed it), so a
-- refund gives back exactly what was taken. `reverses_adjustment_id` marks a refund row.
-- Account erasure deletes a user's rows.
CREATE TABLE IF NOT EXISTS trust_adjustments (
    id                     UUID         NOT NULL,
    user_id                UUID         NOT NULL,
    idempotency_key        VARCHAR(200) NOT NULL,
    rule_key               VARCHAR(64)  NOT NULL,
    delta_applied          INTEGER      NOT NULL,
    related_event_id       UUID,
    related_case_id        UUID,
    related_spot_id        UUID,
    reverses_adjustment_id UUID,
    created_at             TIMESTAMPTZ  NOT NULL,
    CONSTRAINT pk_trust_adjustments PRIMARY KEY (id),
    CONSTRAINT uq_trust_adjustments_idempotency_key UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_trust_adjustments_user ON trust_adjustments (user_id);

CREATE INDEX IF NOT EXISTS idx_trust_adjustments_case
    ON trust_adjustments (related_case_id) WHERE related_case_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trust_adjustments_event ON trust_adjustments (related_event_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_trust_adjustments_reverses
    ON trust_adjustments (reverses_adjustment_id) WHERE reverses_adjustment_id IS NOT NULL;
