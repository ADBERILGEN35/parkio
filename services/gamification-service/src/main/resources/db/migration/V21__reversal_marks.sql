-- trust_ledger_start: the moment the trust ledger (V20, applied in the same Flyway run) started. A
-- case decided before it may have cost trust or points without a ledger record, so an accepted
-- appeal of such a case gives back the rule's amount; a later case has a record, or its penalty was
-- not handled yet. One row, written here so that nothing has to be configured.
CREATE TABLE IF NOT EXISTS trust_ledger_start (
    id         SMALLINT    NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_trust_ledger_start PRIMARY KEY (id),
    CONSTRAINT ck_trust_ledger_start_single CHECK (id = 1)
);

INSERT INTO trust_ledger_start (id, started_at) VALUES (1, now()) ON CONFLICT (id) DO NOTHING;

-- Marks that make a reversal independent of the order in which it and the change it reverses are
-- consumed. They travel on different topics (or can be redriven from a dead-letter topic), so a
-- reversal can be handled first.
--
-- appeal_reversals: one row per case whose appeal was accepted (written by every
-- ModerationDecisionReversed about a spot rejection, DEDUCT_POINTS or REDUCE_TRUST). A penalty of
-- that case (or of that owner and spot) handled later charges nothing. Kept until account erasure.
CREATE TABLE IF NOT EXISTS appeal_reversals (
    case_id           UUID        NOT NULL,
    user_id           UUID        NOT NULL,
    target_type       VARCHAR(32) NOT NULL,
    spot_id           UUID,
    reversal_event_id UUID        NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_appeal_reversals PRIMARY KEY (case_id)
);

CREATE INDEX IF NOT EXISTS idx_appeal_reversals_spot ON appeal_reversals (spot_id, user_id)
    WHERE spot_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_appeal_reversals_user ON appeal_reversals (user_id);

-- claim_undo_marks: an undo that found no claim rewards to reverse yet. The claim it names
-- (spot, claimer, claimedAt) is then rewarded with nothing when it arrives; consumed_by_event_id
-- records that claim, so its redelivery stays a no-op. Kept until account erasure.
CREATE TABLE IF NOT EXISTS claim_undo_marks (
    undo_event_id        UUID        NOT NULL,
    spot_id              UUID        NOT NULL,
    claimer_user_id      UUID        NOT NULL,
    owner_user_id        UUID,
    claimed_at           TIMESTAMPTZ,
    consumed_by_event_id UUID,
    created_at           TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_claim_undo_marks PRIMARY KEY (undo_event_id)
);

CREATE INDEX IF NOT EXISTS idx_claim_undo_marks_spot ON claim_undo_marks (spot_id, claimer_user_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_claim_undo_marks_consumed_by ON claim_undo_marks (consumed_by_event_id)
    WHERE consumed_by_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_claim_undo_marks_owner ON claim_undo_marks (owner_user_id);
