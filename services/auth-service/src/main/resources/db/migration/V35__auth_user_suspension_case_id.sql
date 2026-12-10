-- D-A5: the decision (moderation case id) behind an account's suspension. A restore that names a decision lifts
-- the suspension only when it names this one, so the accepted appeal of an older decision leaves a newer
-- suspension in place. Null when the account is not suspended or the decision is not known (suspended before
-- this column). Expand-only: one nullable column, no constraint, no backfill; older images do not map it.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS suspension_case_id UUID;
