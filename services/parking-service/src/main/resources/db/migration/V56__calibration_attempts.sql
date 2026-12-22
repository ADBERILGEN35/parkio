-- Failed runs of the calibration job on one ledger row, shaped like the shadow jobs' attempts tables (V46,
-- V51). A row that cannot be turned into an observation got none, so the job read it again first at every
-- run, and a batch of such rows stalled the engine for good. After parkio.lifecycle.calibration.max-attempts
-- failed runs in a row the finders now leave the row out for a day at a time. The job is off by default
-- (PARKIO_CALIBRATION_ENABLED).
-- One table per ledger, each with a foreign key: the evaluation id is derived from the user's id, so the row
-- goes with its ledger row when the account is erased (ON DELETE CASCADE).
--
-- The two indexes give the finders the ledger rows of the calibration period in the order they take them.
--
-- Additive: two new, empty tables and two indexes. Images before this release never read them (Hibernate
-- validates mapped entities only), so they run unchanged against this schema; rolling back needs no step.
-- Each foreign key takes a short SHARE ROW EXCLUSIVE lock on its ledger while it is added (the new table is
-- empty, so nothing is scanned), and each index build blocks writes to its ledger while it reads the table
-- once: the shadow jobs wait, no user request writes there. lock_timeout and set_config as in V51.
SELECT set_config('lock_timeout', '5s', true);

CREATE TABLE IF NOT EXISTS trust_calibration_attempts (
    evaluation_id   UUID        NOT NULL,
    attempts        INTEGER     NOT NULL,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    last_failure    VARCHAR(64) NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_trust_calibration_attempts PRIMARY KEY (evaluation_id),
    CONSTRAINT fk_trust_calibration_attempts_evaluation
        FOREIGN KEY (evaluation_id) REFERENCES trust_ledger (evaluation_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS fraud_calibration_attempts (
    evaluation_id   UUID        NOT NULL,
    attempts        INTEGER     NOT NULL,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    last_failure    VARCHAR(64) NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_fraud_calibration_attempts PRIMARY KEY (evaluation_id),
    CONSTRAINT fk_fraud_calibration_attempts_evaluation
        FOREIGN KEY (evaluation_id) REFERENCES fraud_evaluation_ledger (evaluation_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_trust_ledger_evaluated
    ON trust_ledger (evaluated_at, id);

CREATE INDEX IF NOT EXISTS idx_fraud_evaluation_ledger_evaluated
    ON fraud_evaluation_ledger (evaluated_at, id);
