-- A rotated refresh token may be presented once more within a short grace window (a lost response or an
-- immediate retry) and is then answered with its unused successor. This marks that the one replay was
-- granted. Nullable and written only by that conditional update, so an older image keeps working.
ALTER TABLE refresh_tokens
    ADD COLUMN IF NOT EXISTS grace_replayed_at TIMESTAMPTZ;
