-- The time of the latest app-language change applied to preferred_locale (PreferredLocaleChanged from
-- user-service). Events can arrive out of order; an older one than this is ignored. Additive only.
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS preferred_locale_changed_at TIMESTAMPTZ;
