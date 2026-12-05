-- #821: ai-validation reports each spot photo twice, once for the upload (no spot id) and once
-- for the spot. moderation-service records which spot a media object belongs to, from the result
-- that carries both ids, so a result for the media alone is handled as one about that spot and
-- the photo gets one case, on the spot. The first link of a media object is kept.
-- media_id and parking_spot_id are external references (no cross-service FK, ai-context/03).
-- No user ids: account erasure has nothing to rewrite here. Forward-only.
CREATE TABLE media_spot_links (
    media_id        UUID        NOT NULL,
    parking_spot_id UUID        NOT NULL,
    linked_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_media_spot_links PRIMARY KEY (media_id)
);
