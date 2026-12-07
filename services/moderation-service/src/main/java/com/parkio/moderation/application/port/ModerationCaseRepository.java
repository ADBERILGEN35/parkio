package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link ModerationCase}. */
public interface ModerationCaseRepository {

    ModerationCase save(ModerationCase moderationCase);

    Optional<ModerationCase> findById(UUID id);

    /** A still-open (OPEN or IN_REVIEW) case for the target, if any — used to dedupe cases. */
    Optional<ModerationCase> findActiveByTarget(ModerationTargetType targetType, UUID targetId);

    /**
     * Whether a moderator already decided the spot: a case on it was resolved with an action
     * that publishes or rejects a spot ({@code APPROVE}, {@code REJECT} or {@code MARK_RISKY}).
     */
    boolean hasSpotDecision(UUID spotId);

    List<ModerationCase> findRecent();

    List<ModerationCase> findByStatus(ModerationStatus status);

    /** How many decisions {@link #findResolvedTargetingUser} returns at most. */
    int CASES_ABOUT_USER_LIMIT = 50;

    /**
     * The newest {@value #CASES_ABOUT_USER_LIMIT} RESOLVED cases that targeted the user's
     * account, newest decision first.
     */
    List<ModerationCase> findResolvedTargetingUser(UUID userId);
}
