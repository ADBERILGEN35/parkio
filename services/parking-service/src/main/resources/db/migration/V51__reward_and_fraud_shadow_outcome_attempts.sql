-- PKDB-12: failed runs of the reward and fraud shadow jobs on one outcome, shaped like
-- trust_shadow_outcome_attempts (V46). A run that fails writes no ledger row, so the outcome stayed at
-- the head of the job's claim on every run, and a batch of such outcomes stalled the job for good.
-- After a few failed runs in a row the claim now leaves the outcome out for a day at a time. Both jobs
-- are off by default (PARKIO_REWARD_SHADOW_ENABLED, PARKIO_FRAUD_SHADOW_ENABLED).
-- Additive: two new, empty tables. Images before this release never read them (Hibernate validates
-- mapped entities only), so they run unchanged against this schema; rolling back needs no step.
-- The rows hold no user data, and a row goes with its outcome (ON DELETE CASCADE).
-- Each foreign key takes a short SHARE ROW EXCLUSIVE lock on outcome_history while it is added (the new
-- table is empty, so nothing is scanned): lock_timeout bounds the wait behind a long writer, and the
-- migration then fails and the service does not start, instead of queueing every outcome write behind it.
-- set_config(..., true) is SET LOCAL as a function, as in V47 and V49: it ends with Flyway's transaction.
SELECT set_config('lock_timeout', '5s', true);

CREATE TABLE IF NOT EXISTS reward_shadow_outcome_attempts (
    outcome_history_id UUID        NOT NULL,
    attempts           INTEGER     NOT NULL,
    next_attempt_at    TIMESTAMPTZ NOT NULL,
    last_failure       VARCHAR(64) NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_reward_shadow_outcome_attempts PRIMARY KEY (outcome_history_id),
    CONSTRAINT fk_reward_shadow_outcome_attempts_outcome
        FOREIGN KEY (outcome_history_id) REFERENCES outcome_history (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS fraud_shadow_outcome_attempts (
    outcome_history_id UUID        NOT NULL,
    attempts           INTEGER     NOT NULL,
    next_attempt_at    TIMESTAMPTZ NOT NULL,
    last_failure       VARCHAR(64) NOT NULL,
    updated_at         TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_fraud_shadow_outcome_attempts PRIMARY KEY (outcome_history_id),
    CONSTRAINT fk_fraud_shadow_outcome_attempts_outcome
        FOREIGN KEY (outcome_history_id) REFERENCES outcome_history (id) ON DELETE CASCADE
);
