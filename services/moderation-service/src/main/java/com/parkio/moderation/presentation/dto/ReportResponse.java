package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import java.time.Instant;
import java.util.UUID;

/** Response view of a user report. */
public record ReportResponse(
        UUID id,
        UUID reporterUserId,
        ModerationTargetType targetType,
        UUID targetId,
        ModerationReason reason,
        String description,
        UUID caseId,
        Instant createdAt) {

    private static final UUID ERASED = AccountErasureHandler.ERASED_USER_SENTINEL;

    /**
     * The staff view. Erasure keeps a report but replaces an erased reporter's or reported account's
     * id with the sentinel; the free text, written by or about that account, is not shown.
     */
    public static ReportResponse forStaff(UserReport r) {
        return forStaff(r, false);
    }

    /** The staff view; with {@code reporterWithheld}, neither who wrote the report nor its text. */
    public static ReportResponse forStaff(UserReport r, boolean reporterWithheld) {
        boolean erasedParty = ERASED.equals(r.reporterUserId())
                || (r.targetType() == ModerationTargetType.USER && ERASED.equals(r.targetId()));
        return new ReportResponse(r.id(), reporterWithheld ? null : r.reporterUserId(), r.targetType(),
                r.targetId(), r.reason(), erasedParty || reporterWithheld ? null : r.description(), r.caseId(),
                r.createdAt());
    }

    public static ReportResponse from(UserReport r) {
        return new ReportResponse(r.id(), r.reporterUserId(), r.targetType(), r.targetId(),
                r.reason(), r.description(), r.caseId(), r.createdAt());
    }
}
