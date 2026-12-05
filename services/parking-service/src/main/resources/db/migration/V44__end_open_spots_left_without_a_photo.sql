-- #816: before this release, account erasure cleared the photo (media_id) of every spot of the
-- erased user, whatever its status, and parking-service cannot load an open spot without one:
-- the expiry job, nearby search and the moderation timeout job failed or skipped such a row.
-- Erasure now ends the user's open spots first (AccountErasureHandler). This ends the rows an
-- earlier erasure left open, the same way: a spot waiting on moderation fails its review, a
-- published one expires, each with a history row with reason OWNER_ERASED. No event is
-- published.
--
-- Like erasure, this writes no time of its own, only times the spot already had: updated_at
-- stays, a pending spot's decision watermark becomes its last update (at the latest), a published
-- spot's expiry is capped at its last update, and the history row follows the spot's last
-- recorded change by one microsecond, so it still sorts last.
--
-- Only rows of the erased-user sentinel without a photo match, so every other spot is left
-- alone. On a database without such rows (production on 2026-12-02) this changes nothing.

INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at)
SELECT gen_random_uuid(),
       s.id,
       s.status,
       CASE WHEN s.status IN ('PENDING_VALIDATION', 'PENDING_REVIEW') THEN 'REVIEW_FAILED' ELSE 'EXPIRED' END,
       'OWNER_ERASED',
       GREATEST(s.updated_at,
                (SELECT max(h.created_at) FROM parking_spot_status_history h WHERE h.spot_id = s.id))
           + interval '1 microsecond'
FROM parking_spots s
WHERE s.owner_user_id = '00000000-0000-4000-8000-000000000001'
  AND s.media_id IS NULL
  AND s.status IN ('PENDING_VALIDATION', 'PENDING_REVIEW', 'ACTIVE', 'VERIFIED', 'SUSPICIOUS');

UPDATE parking_spots
SET status = CASE WHEN status IN ('PENDING_VALIDATION', 'PENDING_REVIEW') THEN 'REVIEW_FAILED' ELSE 'EXPIRED' END,
    moderation_decided_at = CASE
        WHEN status IN ('PENDING_VALIDATION', 'PENDING_REVIEW') THEN GREATEST(moderation_decided_at, updated_at)
        ELSE moderation_decided_at
    END,
    expires_at = CASE
        WHEN status IN ('PENDING_VALIDATION', 'PENDING_REVIEW') THEN expires_at
        ELSE LEAST(expires_at, updated_at)
    END,
    version = version + 1
WHERE owner_user_id = '00000000-0000-4000-8000-000000000001'
  AND media_id IS NULL
  AND status IN ('PENDING_VALIDATION', 'PENDING_REVIEW', 'ACTIVE', 'VERIFIED', 'SUSPICIOUS');
