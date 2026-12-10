package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationDecision;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/** Persistence port for {@link ModerationDecision} (append-only audit). */
public interface ModerationDecisionRepository {

    ModerationDecision save(ModerationDecision decision);

    /**
     * The staff member behind the latest decision on each of the cases, by case id, for staff to read who
     * decided; cases without a recorded decision (still open, or closed without one) are absent.
     */
    Map<UUID, UUID> findDeciders(Collection<UUID> caseIds);
}
