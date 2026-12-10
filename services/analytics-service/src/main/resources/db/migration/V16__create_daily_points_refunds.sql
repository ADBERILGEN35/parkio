-- Points given back by gamification-service (an accepted appeal or an undone claim) are neither earned
-- nor deducted points, so they are counted here per UTC day instead of in daily_analytics_snapshots:
-- penalty refunds (PointsEarned with refund = true) and reward reversals (PointsDeducted with
-- refund = true), each as a number of events and a sum of points. No user id: the raw analytics_events
-- row of each refund carries it and goes with the user's erasure.
-- Additive: a new table the previous image never reads or writes.
CREATE TABLE IF NOT EXISTS daily_points_refunds (
    snapshot_date          DATE        NOT NULL,
    penalty_refunds        BIGINT      NOT NULL DEFAULT 0,
    penalty_refund_points  BIGINT      NOT NULL DEFAULT 0,
    reward_reversals       BIGINT      NOT NULL DEFAULT 0,
    reward_reversal_points BIGINT      NOT NULL DEFAULT 0,
    updated_at             TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_daily_points_refunds PRIMARY KEY (snapshot_date)
);
