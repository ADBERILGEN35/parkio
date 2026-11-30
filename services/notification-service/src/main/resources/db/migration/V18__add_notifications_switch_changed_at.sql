-- #666: notification_preferences.push_enabled now follows the user's notifications switch, which
-- user-service publishes as NotificationsSwitchChanged on parkio.user.profile. This column keeps the
-- occurredAt of the change applied last, so a late or replayed event cannot undo a newer one.
-- Additive: NULL until the first switch event for the user.
ALTER TABLE notification_preferences ADD COLUMN notifications_switch_changed_at TIMESTAMPTZ;
