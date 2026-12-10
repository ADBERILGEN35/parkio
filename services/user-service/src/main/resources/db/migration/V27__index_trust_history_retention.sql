-- Trust-score history retention (decision D-P1): the job selects its batches by occurred_at alone, which the
-- (user_profile_id, occurred_at) index cannot serve. Additive; older images never read it.
CREATE INDEX IF NOT EXISTS idx_user_trust_score_history_occurred_at
    ON user_trust_score_history (occurred_at);
