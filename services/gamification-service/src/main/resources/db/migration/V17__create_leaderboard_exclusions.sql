-- Accounts hidden from the public leaderboard while suspended. One row per user that has
-- ever been suspended; `changed_at` is the occurredAt of the newest suspension or restore
-- applied, so an older event that arrives late cannot undo a newer one. Additive: the
-- previous image never reads or writes this table.
CREATE TABLE IF NOT EXISTS leaderboard_exclusions (
    user_id    UUID        NOT NULL,
    suspended  BOOLEAN     NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_leaderboard_exclusions PRIMARY KEY (user_id)
);

-- Deterministic leaderboard order: points, then who reached the total first.
CREATE INDEX IF NOT EXISTS idx_user_level_progress_ranking
    ON user_level_progress (total_points DESC, updated_at ASC, user_id ASC);
