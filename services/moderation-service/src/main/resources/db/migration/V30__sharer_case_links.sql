-- PG-18: an administrator can open a case about the account that shared a spot, from a case or a review about that
-- spot. Each row is one such step: the audit of who did it, when and why, and the way back from the account's case to
-- the spot. A spot's own rows never name its sharer (moderation_cases.owner_user_id is whom a rejection charges), so
-- the link is kept here and not on either case.
--
-- origin_case_id is empty for a spot in the review queue that had no case. parking_spot_id and opened_by are external
-- references (no cross-service FK, ai-context/03). opened_case is false when the account already had an open case,
-- which the step only linked. Append-only; the erasure of the administrator's account puts the sentinel in opened_by
-- (PRIV-001), and idx_sharer_case_links_opened_by serves it.
--
-- Expand-only: a new table that the previous image neither reads nor writes. An erasure run by that image leaves
-- opened_by as it is; ErasureBackfillJob finishes it. The foreign keys take a short lock on moderation_cases, which
-- waits for the writes in flight; lock_timeout bounds that wait as in V25.
SELECT set_config('lock_timeout', '5s', true);

CREATE TABLE sharer_case_links (
    id              UUID        NOT NULL,
    case_id         UUID        NOT NULL,
    origin_case_id  UUID,
    parking_spot_id UUID        NOT NULL,
    reason          VARCHAR(32) NOT NULL,
    opened_by       UUID        NOT NULL,
    opened_case     BOOLEAN     NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_sharer_case_links PRIMARY KEY (id),
    CONSTRAINT fk_sharer_case_links_case FOREIGN KEY (case_id) REFERENCES moderation_cases (id),
    CONSTRAINT fk_sharer_case_links_origin FOREIGN KEY (origin_case_id) REFERENCES moderation_cases (id)
);

CREATE INDEX idx_sharer_case_links_case ON sharer_case_links (case_id);
CREATE INDEX idx_sharer_case_links_spot ON sharer_case_links (parking_spot_id);
CREATE INDEX idx_sharer_case_links_opened_by ON sharer_case_links (opened_by);
