package com.parkio.moderation.application.port;

import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link UserReport}. */
public interface UserReportRepository {

    UserReport save(UserReport report);

    boolean existsByReporterAndTargetAndReason(UUID reporterUserId, ModerationTargetType targetType,
                                               UUID targetId, ModerationReason reason);

    /**
     * Blocks until this transaction holds the reporter's report lock, so two reports of one user at once are
     * counted one after the other against the report limit. Held until the transaction ends; stores nothing.
     */
    void lockReporter(UUID reporterUserId);

    /**
     * When the reporter filed their {@code n}-th newest report after {@code since} ({@code n} from 1); empty
     * when they filed fewer than {@code n} reports since then.
     */
    Optional<Instant> findNthNewestReportTimeSince(UUID reporterUserId, Instant since, int n);

    /** Whether the reporter already filed a report that fed the case. */
    boolean existsByReporterAndCaseId(UUID reporterUserId, UUID caseId);

    /** How many of their own reports a user sees. */
    int REPORTS_OF_REPORTER_LIMIT = 100;

    /** The newest {@value #REPORTS_OF_REPORTER_LIMIT} reports the user filed, newest first. */
    List<UserReport> findByReporterUserId(UUID reporterUserId);

    /** Whether any user report fed the case. */
    boolean existsByCaseId(UUID caseId);

    /** One page of the reports that fed the case, newest first. For staff only: it names the reporters. */
    List<UserReport> findByCaseId(UUID caseId, int page, int size);

    /**
     * A report in a staff list. {@code ownerUnknown}: it is about a spot or a photo whose owner
     * moderation cannot tell ({@code spot_owners}, the photo's spot link and the case name nobody), so
     * the viewer might be the owner.
     */
    record Listed(UserReport report, boolean ownerUnknown) {
    }

    /**
     * One page of every report, newest first (ties by id), or only of those that opened or fed no case.
     * Leaves out, before paging, the reports about the viewer's own spots and photos of them, as far as
     * moderation knows them ({@code spot_owners}, directly or through {@code media_spot_links}, or a case
     * naming the viewer as owner), and, with {@code hideAboutViewerAccount}, those about the viewer's
     * account. For staff only: it names the reporters.
     */
    List<Listed> findRecent(boolean withoutCaseOnly, UUID viewerId, boolean hideAboutViewerAccount,
                            int page, int size);
}
