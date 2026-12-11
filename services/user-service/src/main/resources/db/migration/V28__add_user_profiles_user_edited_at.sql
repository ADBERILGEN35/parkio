-- #994 review: when the user last set the display name or the language, and the occurredAt of the last
-- UserRegistrationRestarted applied to the profile. A restart older than either (a late or reordered event) leaves
-- the profile as it is. Additive and nullable; older images never read them.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS user_edited_at TIMESTAMPTZ;
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS registration_restarted_at TIMESTAMPTZ;
