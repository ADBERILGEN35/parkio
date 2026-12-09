package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationTargetType;
import java.util.UUID;

/**
 * Serializes the use cases that open or feed a case about an account or a photo, as
 * {@link SpotModerationLock} does for a spot. Without it, two serious reports about one target
 * arriving at once, under READ COMMITTED, each see no open case and no earlier report: both open a
 * case, or one reporter feeds the case twice.
 *
 * <p>The lock is held until the caller's transaction ends and stores nothing, so it keeps no user id
 * that account erasure would have to rewrite.
 */
public interface CaseTargetLock {

    /** Blocks until this transaction holds the target's lock. Re-entrant within the transaction. */
    void lock(ModerationTargetType targetType, UUID targetId);
}
