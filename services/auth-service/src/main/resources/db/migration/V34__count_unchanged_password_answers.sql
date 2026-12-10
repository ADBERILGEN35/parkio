-- D-P22 (E2E-WA-22): a reset link answers "choose a different password" (PASSWORD_UNCHANGED) at most a few times;
-- the count lives on the link. Expand-only: one nullable column with a default, no constraint, no backfill (a
-- missing count reads as 0). Older images do not map the column, and their inserts get the default.
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS unchanged_password_answers INTEGER DEFAULT 0;
