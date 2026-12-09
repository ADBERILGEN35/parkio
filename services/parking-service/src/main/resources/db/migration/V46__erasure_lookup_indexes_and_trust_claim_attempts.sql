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
