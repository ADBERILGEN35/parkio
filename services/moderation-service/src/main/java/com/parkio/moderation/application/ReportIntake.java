package com.parkio.moderation.application;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ReportCheckMetrics;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Files a user's report: checks a reported spot with parking-service first, with no transaction
 * open, then hands the report to {@link ModerationApplicationService#createReport}. The check is an
 * HTTP call of up to a few seconds; inside the report's transaction it would hold a pooled
 * connection and the reporter's fence for that long.
 *
 * <p>A spot report is refused when parking-service does not know the spot ({@code SPOT_NOT_FOUND})
 * or the reporter shared it ({@code FORBIDDEN}). A spot {@code spot_owners} knows exists and its
 * owner is checked inside the report's transaction, so parking-service is asked only about the
 * others. When it cannot answer, the report is taken unchecked: refusing reports during an outage
 * would lose safety signals, and no answer never means that the spot does not exist. Such reports
 * are counted by why the check failed, so a check that is off (a wrong shared secret) is seen.
 *
 * <p>A report on a photo linked to a spot ({@code media_spot_links}) whose owner {@code spot_owners}
 * does not know is checked the same way, about that spot: the reporter who shared it is refused
 * ({@code FORBIDDEN}). The photo is the target, so a spot parking-service does not know refuses
 * nothing, and an unanswered check takes the report unchecked and counts it, as above.
 */
@Component
public class ReportIntake {

    private static final Logger log = LoggerFactory.getLogger(ReportIntake.class);

    private final ModerationApplicationService moderation;
    private final SpotSubmitterCheck spotSubmitters;
    private final SpotOwners spotOwners;
    private final MediaSpotLinkRepository mediaSpots;
    private final ReportCheckMetrics metrics;

    public ReportIntake(ModerationApplicationService moderation, SpotSubmitterCheck spotSubmitters,
                        SpotOwners spotOwners, MediaSpotLinkRepository mediaSpots, ReportCheckMetrics metrics) {
        this.moderation = moderation;
        this.spotSubmitters = spotSubmitters;
        this.spotOwners = spotOwners;
        this.mediaSpots = mediaSpots;
        this.metrics = metrics;
    }

    public UserReport file(CreateReportCommand command) {
        // A user over the report limit is refused before parking-service is asked anything.
        moderation.refuseOverReportLimit(command.reporterUserId());
        if (command.targetType() == ModerationTargetType.PARKING_SPOT) {
            refuseUnknownOrOwnSpot(command.targetId(), command.reporterUserId());
        } else if (command.targetType() == ModerationTargetType.MEDIA) {
            mediaSpots.findSpotOf(command.targetId())
                    .ifPresent(spotId -> refuseOwnPhoto(spotId, command.reporterUserId()));
        }
        return moderation.createReport(command);
    }

    private void refuseUnknownOrOwnSpot(UUID spotId, UUID reporterId) {
        if (askParking(spotId, reporterId) == SpotSubmitterCheck.Answer.UNKNOWN_SPOT) {
            throw new ModerationException(ModerationErrorCode.SPOT_NOT_FOUND, "There is no such spot to report.");
        }
    }

    private void refuseOwnPhoto(UUID spotId, UUID reporterId) {
        askParking(spotId, reporterId);
    }

    /**
     * Asks parking-service about a spot {@code spot_owners} does not know and refuses the reporter who
     * shared it. Null when the owner is known here (the report's transaction checks it) or parking-service
     * gave no answer (the report is taken unchecked and counted).
     */
    private SpotSubmitterCheck.Answer askParking(UUID spotId, UUID reporterId) {
        if (spotOwners.findOwner(spotId).isPresent()) {
            return null;
        }
        SpotSubmitterCheck.Answer answer;
        try {
            answer = spotSubmitters.check(spotId, reporterId);
        } catch (ModerationException unavailable) {
            if (unavailable.errorCode() != ModerationErrorCode.PARKING_UNAVAILABLE) {
                throw unavailable;
            }
            SpotSubmitterCheck.FailureKind kind = unavailable instanceof SpotSubmitterCheck.Unavailable known
                    ? known.kind() : SpotSubmitterCheck.FailureKind.UNREACHABLE;
            metrics.reportAcceptedUnchecked(kind);
            log.warn("Report on a spot or its photo taken unchecked: parking-service gave no answer spotId={} "
                    + "failure={}", spotId, kind);
            return null;
        }
        if (answer == SpotSubmitterCheck.Answer.SUBMITTED) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "You cannot report a spot you shared.");
        }
        return answer;
    }
}
