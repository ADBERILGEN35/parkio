package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import java.util.List;
import java.util.UUID;

/** Persistence port for {@link UserReport}. */
public interface UserReportRepository {

    UserReport save(UserReport report);

    boolean existsByReporterAndTargetAndReason(UUID reporterUserId, ModerationTargetType targetType,
                                               UUID targetId, ModerationReason reason);

    /** Whether the reporter already filed a report that fed the case. */
    boolean existsByReporterAndCaseId(UUID reporterUserId, UUID caseId);

    List<UserReport> findByReporterUserId(UUID reporterUserId);

    /** Whether any user report fed the case. */
    boolean existsByCaseId(UUID caseId);

    /** One page of the reports that fed the case, newest first. For staff only: it names the reporters. */
    List<UserReport> findByCaseId(UUID caseId, int page, int size);

    /**
     * One page of every report, newest first (ties by id), or only of those that opened or fed no case.
     * Leaves out the reports about the viewer's own spots, as far as moderation knows them
     * ({@code spot_owners}, or a case naming the viewer as owner), and, with
     * {@code hideAboutViewerAccount}, those about the viewer's account. For staff only: it names the
     * reporters.
     */
    List<UserReport> findRecent(boolean withoutCaseOnly, UUID viewerId, boolean hideAboutViewerAccount,
                                int page, int size);
}
