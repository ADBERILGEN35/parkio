-- An account erasure looks these tables up by the user alone, in one transaction that holds the
-- user's fence. Their older indexes lead with the subject type or cover only part of the rows, so
-- each erasure read them end to end. No rows change here. Each build blocks writes to its table
-- while it runs, which is short at the current sizes.
CREATE INDEX IF NOT EXISTS idx_parking_sessions_user_id
    ON parking_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_trust_ledger_subject_id
    ON trust_ledger (subject_id);

CREATE INDEX IF NOT EXISTS idx_trust_snapshot_subject_id
    ON trust_snapshot (subject_id);

CREATE INDEX IF NOT EXISTS idx_fraud_evaluation_ledger_subject_id
    ON fraud_evaluation_ledger (subject_id);

CREATE INDEX IF NOT EXISTS idx_pending_reward_ledger_subject_id
    ON pending_reward_ledger (reward_subject_id);

-- Failed runs of the trust shadow job on one outcome: unreadable by the running build, or an
-- update that failed. The claim leaves an outcome out until next_attempt_at, so a few of them
-- cannot fill every batch. Holds no user data; a row goes with its outcome.
CREATE TABLE trust_shadow_outcome_attempts (
    outcome_history_id UUID        NOT NULL,
    attempts           INTEGER     NOT NULL,
    next_attempt_at    TIMESTAMPTZ NOT NULL,
    last_failure       VARCHAR(64) NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_trust_shadow_outcome_attempts PRIMARY KEY (outcome_history_id),
    CONSTRAINT fk_trust_shadow_outcome_attempts_outcome
        FOREIGN KEY (outcome_history_id) REFERENCES outcome_history (id) ON DELETE CASCADE
);
