-- The eventId of the ParkingSpotRejectionApplied that set applied_at. The owner's penalty names it as
-- its relatedEventId, also when that event is handled before the moderator's decision, so that
-- notification-service adds the points and trust to the notice of the rejection instead of sending a
-- second one (D-B8). Null in rows an earlier image wrote.
-- Additive: the previous image names its columns in every statement and never reads this one.
--
-- event_producer_milestones (V19) is no longer read or written: a decision now always waits for the
-- applied rejection. The table stays because the previous image still uses it.
--
-- lock_timeout: behind a long transaction on the table the migration fails, as in V20, instead of the
-- consumers queueing behind it.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE spot_rejection_penalties ADD COLUMN IF NOT EXISTS applied_event_id UUID;
