-- #994 review: when the user last set the display name or the language. A UserRegistrationRestarted that happened
-- before it (a late event) leaves the profile as the user set it. Additive and nullable; older images never read it.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS user_edited_at TIMESTAMPTZ;
