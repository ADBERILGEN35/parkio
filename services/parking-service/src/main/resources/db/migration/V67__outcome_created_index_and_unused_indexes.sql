-- The trust job read every outcome of the retention period (a year) at every tick, to see that nearly all of
-- them have their ledger row. It now reads on from the first outcome it has not settled, in the order they were
-- stored, and every index on outcome_history so far leads with another column. No rows change here.
--
-- Images before this release run unchanged against this schema; rolling back needs no step.
-- Plain CREATE INDEX, as V57: the build reads the table once and blocks its inserts meanwhile. Only the outcome
-- job writes there, never a user request. lock_timeout and set_config as in V51.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_outcome_history_created
    ON outcome_history (created_at, id);
