-- The time of the latest app-language change applied to preferred_locale (PreferredLocaleChanged from
-- user-service). Events can arrive out of order; an older one than this is ignored, and of two with the same
-- time the later arrival wins (Kafka keeps per-user order on the authUserId key). Additive only.
-- The ALTER takes an ACCESS EXCLUSIVE lock on auth_users; lock_timeout bounds the wait behind a long
-- transaction (the migration fails and the service does not start) instead of stalling every login. As in V30.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS preferred_locale_changed_at TIMESTAMPTZ;
