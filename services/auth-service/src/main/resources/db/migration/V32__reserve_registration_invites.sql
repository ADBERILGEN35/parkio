-- D-D4: an invite is reserved when an account registers with it and spent when that account verifies its
-- address, so one invite admits at most one verified account and an unverified registration does not use it up.
--
-- Expand-only: three nullable columns and one partial index, no new constraint. An older image ignores the columns:
-- it sees a reserved invite as unused (consumed_at stays NULL) and verifies any account freely, as it does today.
-- Adding a nullable column without a default changes only the catalogue, but it needs a short exclusive lock on
-- auth_users: lock_timeout makes the migration fail (and the service not start) instead of queueing sign-ins
-- behind a long transaction. The index is small (invites are few).
SELECT set_config('lock_timeout', '5s', true);

ALTER TABLE registration_invites ADD COLUMN IF NOT EXISTS reserved_by_user_id UUID;
ALTER TABLE registration_invites ADD COLUMN IF NOT EXISTS reserved_at TIMESTAMPTZ;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS registration_invite_id UUID;

CREATE INDEX IF NOT EXISTS idx_registration_invites_reserved_by
    ON registration_invites (reserved_by_user_id)
    WHERE reserved_by_user_id IS NOT NULL;
