-- #841: account erasure in parking-service ends the owner's open spots (#816: pending ones fail
-- their review, published ones expire, reason OWNER_ERASED) and publishes no event, so
-- moderation-service never heard that those spots take no decision any more. Since #841
-- moderation-service's own erasure closes the erased owner's open spot cases. This closes the
-- ones an erasure left open before that: open PARKING_SPOT cases whose owner id is already the
-- erased-user sentinel, every other open case on those spots, and the open MEDIA cases of the
-- photos linked to them (media_spot_links, #821), which close on the media.
--
-- No live spot is behind these cases. parking-service ends every open spot of an erased owner in
-- the erasure transaction (AccountErasureHandler.endOpenSpots, #816), and its V44 ended the ones
-- earlier erasures left open (every sentinel spot without a photo, and erasure always cleared the
-- photo). REVIEW_FAILED and EXPIRED are terminal there, and only erasure moves a spot to the
-- sentinel.
--
-- Same as erasure: each spot is recorded in spot_review_failures with reason OWNER_ERASED (a
-- failure already recorded is kept), so moderation-service refuses later decisions on it with 409
-- CASE_EXPIRED and opens no new case for it, and its open cases close as EXPIRED with the spot's
-- reason. No decision is recorded and no event is sent: nobody decided.
--
-- Nothing here carries a time of its own (the #816 / #837 rule erasure follows: no row may carry
-- the time of an erasure). A case closes at its own last change, GREATEST(opened_at, updated_at),
-- as resolved_at and updated_at. The spot's failure is stamped with the latest of those, and a lock
-- row this creates gets the case's opening time. The version bump makes a copy an application
-- instance loaded earlier fail its optimistic lock.
--
-- A spot case that carries no owner id (one an AI result or a report opened) is not reached:
-- nothing in this database says whose spot it is (spot moderation runbook, "An erased owner's
-- spots"). Data only, forward-only. A second run finds no open case of the sentinel and changes
-- nothing.

-- Lock the spots first, as every use case that writes a spot's case does (#814), in spot-id order:
-- the order the erasure handler locks several spots in.
INSERT INTO spot_moderation_locks (parking_spot_id, created_at)
SELECT target_id, min(opened_at)
FROM moderation_cases
WHERE target_type = 'PARKING_SPOT'
  AND owner_user_id = '00000000-0000-4000-8000-000000000001'
  AND status IN ('OPEN', 'IN_REVIEW')
GROUP BY target_id
ON CONFLICT (parking_spot_id) DO NOTHING;

SELECT l.parking_spot_id
FROM spot_moderation_locks l
WHERE l.parking_spot_id IN (SELECT c.target_id FROM moderation_cases c
                            WHERE c.target_type = 'PARKING_SPOT'
                              AND c.owner_user_id = '00000000-0000-4000-8000-000000000001'
                              AND c.status IN ('OPEN', 'IN_REVIEW'))
ORDER BY l.parking_spot_id
FOR UPDATE;

INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
SELECT target_id, 'OWNER_ERASED', max(GREATEST(opened_at, updated_at)), max(GREATEST(opened_at, updated_at))
FROM moderation_cases
WHERE target_type = 'PARKING_SPOT'
  AND owner_user_id = '00000000-0000-4000-8000-000000000001'
  AND status IN ('OPEN', 'IN_REVIEW')
GROUP BY target_id
ON CONFLICT (parking_spot_id) DO NOTHING;

-- The photos' cases first: the spots are found through their spot cases that are still open.
UPDATE moderation_cases m
SET status = 'EXPIRED',
    expiry_reason = f.reason,
    resolved_at = GREATEST(m.opened_at, m.updated_at),
    updated_at = GREATEST(m.opened_at, m.updated_at),
    version = m.version + 1
FROM media_spot_links l
JOIN spot_review_failures f ON f.parking_spot_id = l.parking_spot_id
WHERE m.target_type = 'MEDIA'
  AND m.status IN ('OPEN', 'IN_REVIEW')
  AND m.target_id = l.media_id
  AND l.parking_spot_id IN (SELECT c.target_id FROM moderation_cases c
                            WHERE c.target_type = 'PARKING_SPOT'
                              AND c.owner_user_id = '00000000-0000-4000-8000-000000000001'
                              AND c.status IN ('OPEN', 'IN_REVIEW'));

UPDATE moderation_cases c
SET status = 'EXPIRED',
    expiry_reason = f.reason,
    resolved_at = GREATEST(c.opened_at, c.updated_at),
    updated_at = GREATEST(c.opened_at, c.updated_at),
    version = c.version + 1
FROM spot_review_failures f
WHERE c.target_type = 'PARKING_SPOT'
  AND c.status IN ('OPEN', 'IN_REVIEW')
  AND f.parking_spot_id = c.target_id
  AND c.target_id IN (SELECT s.target_id FROM moderation_cases s
                      WHERE s.target_type = 'PARKING_SPOT'
                        AND s.owner_user_id = '00000000-0000-4000-8000-000000000001'
                        AND s.status IN ('OPEN', 'IN_REVIEW'));
