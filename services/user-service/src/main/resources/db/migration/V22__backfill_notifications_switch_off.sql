-- #666: notification-service now gates every push on the user's notifications switch, which it learns
-- from NotificationsSwitchChanged events on parkio.user.profile (UserOutboxRelay). A user who turned
-- the switch off before this release has no such event yet. Queue one per switched-off profile, so
-- their pushes stop from the first deploy. One-time: Flyway runs a versioned migration once.
--
-- The payload is the event's JSON contract (docs/architecture/event-contracts.md). occurredAt is the
-- migration time: the application writes its first event only after Flyway has finished, so any
-- real change made from then on is newer and wins in notification-service. Erased users are left out.
-- Users with the switch on need no event: notification-service treats a user it has no event for as on.
INSERT INTO outbox_events (id, event_id, aggregate_type, aggregate_id, event_type, payload, occurred_at)
SELECT gen_random_uuid(),
       pending.event_id,
       'UserPreference',
       pending.auth_user_id,
       'NotificationsSwitchChanged',
       json_build_object(
               'eventId', pending.event_id,
               'authUserId', pending.auth_user_id,
               'notificationsEnabled', FALSE,
               'occurredAt', to_char(pending.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
       )::text,
       pending.occurred_at
FROM (SELECT gen_random_uuid() AS event_id,
             profile.auth_user_id,
             now()             AS occurred_at
      FROM user_preferences preference
               JOIN user_profiles profile ON profile.id = preference.user_profile_id
      WHERE preference.notifications_enabled = FALSE
        AND NOT EXISTS (SELECT 1
                        FROM erased_user_tombstones tombstone
                        WHERE tombstone.auth_user_id = profile.auth_user_id)) AS pending;
