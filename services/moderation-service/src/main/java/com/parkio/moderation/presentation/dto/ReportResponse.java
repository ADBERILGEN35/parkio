package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * Response view of a user report. {@code caseState} (additive) says whether the case the report fed is still
 * open: {@code null} when the report fed no case, {@code OPEN} while the case waits or is in review,
 * {@code CLOSED} once it is resolved, dismissed or expired. It says nothing about the outcome, the action or who
 * decided: a reporter learns that the report was handled, not what happened to the other person.
 */
public record ReportResponse(
        UUID id,
        UUID reporterUserId,
        ModerationTargetType targetType,
        UUID targetId,
        ModerationReason reason,
        String description,
        UUID caseId,
        Instant createdAt,
        String caseState) {

    private static final UUID ERASED = AccountErasureHandler.ERASED_USER_SENTINEL;
    private static final String CASE_OPEN = "OPEN";
    private static final String CASE_CLOSED = "CLOSED";

    /**
     * The staff view. Erasure keeps a report but replaces an erased reporter's or reported account's
     * id with the sentinel; the free text, written by or about that account, is not shown.
     * {@code caseStatuses} holds the status of the report's case by case id.
     */
    public static ReportResponse forStaff(UserReport r, Map<UUID, ModerationStatus> caseStatuses) {
        return forStaff(r, false, caseStatuses);
    }

    /** The staff view; with {@code reporterWithheld}, neither who wrote the report nor its text. */
    public static ReportResponse forStaff(UserReport r, boolean reporterWithheld,
                                          Map<UUID, ModerationStatus> caseStatuses) {
        boolean erasedParty = ERASED.equals(r.reporterUserId())
                || (r.targetType() == ModerationTargetType.USER && ERASED.equals(r.targetId()));
        return new ReportResponse(r.id(), reporterWithheld ? null : r.reporterUserId(), r.targetType(),
                r.targetId(), r.reason(), erasedParty || reporterWithheld ? null : r.description(), r.caseId(),
                r.createdAt(), caseState(r.caseId(), caseStatuses));
    }

    /** The reporter's view of their own report; {@code caseStatuses} as for the staff view. */
    public static ReportResponse from(UserReport r, Map<UUID, ModerationStatus> caseStatuses) {
        return new ReportResponse(r.id(), r.reporterUserId(), r.targetType(), r.targetId(),
                r.reason(), r.description(), r.caseId(), r.createdAt(), caseState(r.caseId(), caseStatuses));
    }

    /**
     * {@code CLOSED} once the case is terminal ({@link ModerationStatus#isTerminal()}), otherwise {@code OPEN};
     * {@code null} without a case. A report's case always exists (foreign key); a status that was not read
     * counts as open, which is also what a client shows without the field.
     */
    private static String caseState(UUID caseId, Map<UUID, ModerationStatus> caseStatuses) {
        if (caseId == null) {
            return null;
        }
        ModerationStatus status = caseStatuses.get(caseId);
        return status != null && status.isTerminal() ? CASE_CLOSED : CASE_OPEN;
    }
}
