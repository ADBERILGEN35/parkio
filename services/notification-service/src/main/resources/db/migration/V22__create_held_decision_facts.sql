-- C16 (#987): an event of a decision that may not create the decision's notice alone, such as the owner's points
-- taken back before the undo of the claim arrives, holds what it says here until the notice is created. The event
-- that creates the notice folds the user's held facts into it and removes every fact held about the decision. Account
-- erasure removes a user's held facts; the notification retention (NotificationRetentionJob's settings) removes those
-- whose notice never came.
--
-- Expand-only: a new, empty table; nothing else changes. An older image does not know the table and leaves it alone:
-- after a rollback, a refund that arrives before its undo is dropped again, as before, and rows held meanwhile stay
-- until a newer image's retention or erasure removes them.
--
-- Idempotent: run again, it changes nothing (IF NOT EXISTS throughout).
CREATE TABLE IF NOT EXISTS held_decision_facts (
    id          UUID        NOT NULL,
    decision_id UUID        NOT NULL,
    user_id     UUID        NOT NULL,
    facts       TEXT        NOT NULL,
    held_at     TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_held_decision_facts PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS idx_held_decision_facts_decision ON held_decision_facts (decision_id);
CREATE INDEX IF NOT EXISTS idx_held_decision_facts_user ON held_decision_facts (user_id);
CREATE INDEX IF NOT EXISTS idx_held_decision_facts_held_at ON held_decision_facts (held_at);
