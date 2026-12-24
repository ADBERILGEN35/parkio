-- The deletion of an account takes the user's id out of the decisions they made as staff. It looked for it in three
-- columns without an index, so every deletion, of a driver as well, read appeals, moderation_decisions and
-- moderation_cases in full inside its transaction. No rows change here, and the previous image keeps the indexes up
-- to date without knowing them.
--
-- Partial where the column can be empty: a case nobody took and an open appeal name no staff member.
-- moderation_decisions.moderator_id is NOT NULL, so its index holds every row.
--
-- Plain CREATE INDEX: each build reads its table once, and writes to it wait for that long. moderation_cases, appeals
-- and moderation_decisions are small today, one row per case, appeal and decision; at a million rows a build took less
-- than a second. Lock and timeout as in V25.
SELECT set_config('lock_timeout', '5s', true);

CREATE INDEX IF NOT EXISTS idx_moderation_cases_assigned_moderator
    ON moderation_cases (assigned_moderator_id)
    WHERE assigned_moderator_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_appeals_resolver_moderator
    ON appeals (resolver_moderator_id)
    WHERE resolver_moderator_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_moderation_decisions_moderator
    ON moderation_decisions (moderator_id);
