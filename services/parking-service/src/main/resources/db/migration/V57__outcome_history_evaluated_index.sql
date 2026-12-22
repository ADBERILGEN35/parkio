-- The shadow jobs claim outcomes in evaluation order from the start of the retention period, and the outcome
-- retention looks for the spots whose outcomes are older than it. Every index on outcome_history so far leads
-- with another column, so both read the whole table. No rows change here.
--
-- Images before this release run unchanged against this schema; rolling back needs no step.
-- Plain CREATE INDEX, as V52: the build reads the table once and blocks its inserts meanwhile. Only the outcome
-- job writes there, never a user request; it waits, or fails its row and tries it again a minute later.
-- lock_timeout and set_config as in V51.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_outcome_history_evaluated
    ON outcome_history (evaluated_at, id);
