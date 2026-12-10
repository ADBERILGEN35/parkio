package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link ModerationCase}. */
public interface ModerationCaseRepository {

    ModerationCase save(ModerationCase moderationCase);

    Optional<ModerationCase> findById(UUID id);

    /** The cases with the given ids that exist, in one query, in no particular order. */
    List<ModerationCase> findAllById(Collection<UUID> ids);

    /** A still-open (OPEN or IN_REVIEW) case for the target, if any — used to dedupe cases. */
    Optional<ModerationCase> findActiveByTarget(ModerationTargetType targetType, UUID targetId);

    /**
     * Whether a moderator already decided the spot: a case on it was resolved with an action
     * that publishes or rejects a spot ({@code APPROVE}, {@code REJECT} or {@code MARK_RISKY}).
     */
    boolean hasSpotDecision(UUID spotId);

    /** How many items a staff list returns when the caller names no page size, and at most. */
    int STAFF_LIST_DEFAULT_SIZE = 200;

    /**
     * One page of every case: the still-open ones (OPEN, IN_REVIEW) first, so waiting work never
     * drops out behind newer closed cases, then the rest; newest first within each group.
     */
    List<ModerationCase> findRecent(int page, int size);

    /** One page of the cases with {@code status}, newest first. */
    List<ModerationCase> findByStatus(ModerationStatus status, int page, int size);

    /** Every case with {@code status}, newest first (the still-open lists, which hold waiting work). */
    List<ModerationCase> findByStatus(ModerationStatus status);

    /** How many decisions {@link #findResolvedTargetingUser} returns at most. */
    int CASES_ABOUT_USER_LIMIT = 50;

    /**
     * The newest {@value #CASES_ABOUT_USER_LIMIT} decisions about the user, newest decision first:
     * the RESOLVED cases that targeted their account, and the RESOLVED cases about a spot whose
     * recorded owner they are that rejected the spot ({@code REJECT}, or a stored {@code MARK_RISKY}).
     */
    List<ModerationCase> findDecisionsAbout(UUID userId);

    /**
     * The account's latest decision on its status (D-A5): of the RESOLVED cases about the account decided with
     * {@code SUSPEND_USER} or {@code RESTORE_USER}, admin-panel suspensions recorded as cases included, the one
     * decided last (latest {@code resolvedAt}, then the greatest id); empty when there is none.
     */
    Optional<ModerationCase> findLatestAccountStatusDecision(UUID userId);
}
