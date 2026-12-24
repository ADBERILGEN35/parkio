package com.parkio.moderation.application;

import com.parkio.moderation.application.port.CaseTargetLock;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.OutboxEventAppender;
import com.parkio.moderation.application.port.SharerCaseLinkRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.SharerCaseLink;
import com.parkio.moderation.domain.event.ModerationCaseOpenedEvent;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * From a spot to the account that shared it (PG-18). Suspending, restoring and penalising act on a case about an
 * account, and nothing about a spot names its sharer; here an administrator opens the account's case from a case or a
 * review about the spot.
 *
 * <p>Reserved to ADMIN, like the actions the case is for, because its answer names the account. Checked here as well
 * as at the controller (defense in depth). Nobody opens a case about themselves this way, not even a super admin.
 *
 * <p>The sharer is who this service already knows as the spot's owner: the one recorded on the case, else the one of
 * the spot's {@code ParkingSpotCreated} ({@link SpotOwners}). A spot from before V20 and a spot of an erased account
 * have none ({@code SPOT_OWNER_UNKNOWN}).
 *
 * <p>The spot's case is left as it is, whatever its status: an owner written on it would be charged for its rejection.
 * What ties the two cases is a {@link SharerCaseLink}, one row per step. An account that already has an open case gets
 * no second one: the step links that case, whose reason and reports stay what they were.
 */
@Service
@Transactional
public class SharerCases {

    private final ModerationCaseRepository cases;
    private final SharerCaseLinkRepository links;
    private final SpotOwners spotOwners;
    private final MediaSpotLinkRepository mediaSpots;
    private final ModerationOwnerFence ownerFence;
    private final CaseTargetLock targetLock;
    private final OutboxEventAppender outbox;
    private final Clock clock;

    public SharerCases(ModerationCaseRepository cases,
                       SharerCaseLinkRepository links,
                       SpotOwners spotOwners,
                       MediaSpotLinkRepository mediaSpots,
                       ModerationOwnerFence ownerFence,
                       CaseTargetLock targetLock,
                       OutboxEventAppender outbox,
                       Clock clock) {
        this.cases = cases;
        this.links = links;
        this.spotOwners = spotOwners;
        this.mediaSpots = mediaSpots;
        this.ownerFence = ownerFence;
        this.targetLock = targetLock;
        this.outbox = outbox;
        this.clock = clock;
    }

    /** The case about the account, and whether this step opened it or found it open. */
    public record Opened(ModerationCase accountCase, boolean isNew) {
    }

    /** Opens the case about the sharer from a case about their spot or a photo of it, decided or not. */
    public Opened openFromCase(UUID originCaseId, UUID adminId, boolean callerIsAdmin, ModerationReason reason) {
        requireAdmin(callerIsAdmin);
        ModerationCase origin = requireCase(originCaseId);
        if (origin.targetType() == ModerationTargetType.USER) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "This case is about an account already.");
        }
        return open(spotOf(origin).orElseThrow(SharerCases::sharerUnknown), Optional.of(origin), adminId, reason);
    }

    /** Opens it from the review queue. The spot keeps waiting for its decision and gets no case of its own. */
    public Opened openFromSpotReview(UUID parkingSpotId, UUID adminId, boolean callerIsAdmin, ModerationReason reason) {
        requireAdmin(callerIsAdmin);
        return open(parkingSpotId, cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, parkingSpotId),
                adminId, reason);
    }

    /**
     * What ties a case about an account to the spots that led to it, or a case about a spot (or its photo) to the cases
     * about its sharer, newest first. Every step has its own row; a case and a spot that several administrators tied
     * show once, with the first step.
     *
     * <p>Who opened a case about an administrator, and from which spot, is not theirs to read, as the reports behind
     * it are not ({@code OWN_CASE_DECISION}, a super admin excepted).
     */
    @Transactional(readOnly = true)
    public List<SharerCaseLink> linksOf(UUID caseId, UUID viewerId, boolean viewerIsAdmin, boolean viewerIsSuperAdmin) {
        requireAdmin(viewerIsAdmin);
        ModerationCase shown = requireCase(caseId);
        boolean aboutAccount = shown.targetType() == ModerationTargetType.USER;
        List<SharerCaseLink> steps = aboutAccount
                ? links.findByCase(caseId)
                : spotOf(shown).map(links::findBySpot).orElseGet(List::of);
        List<ModerationCase> accountCases = aboutAccount
                ? List.of(shown)
                : cases.findAllById(steps.stream().map(SharerCaseLink::caseId).distinct().toList());
        if (!viewerIsSuperAdmin && accountCases.stream().anyMatch(accountCase -> accountCase.targetsUser(viewerId))) {
            throw new ModerationException(ModerationErrorCode.OWN_CASE_DECISION,
                    "Who opened a case about your own account, and from which spot, is not shown to you.");
        }
        LinkedHashMap<List<UUID>, SharerCaseLink> firstSteps = new LinkedHashMap<>();
        steps.forEach(step -> firstSteps.putIfAbsent(List.of(step.caseId(), step.parkingSpotId()), step));
        return List.copyOf(firstSteps.sequencedValues().reversed());
    }

    private Opened open(UUID spotId, Optional<ModerationCase> origin, UUID adminId, ModerationReason reason) {
        if (!reason.isReportable()) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "This reason is recorded by moderation only; choose another one.");
        }
        // Both fences before the account's lock, as in every use case that takes them: an erasure waiting for a fence
        // can then never sit between them. An erased administrator is not recorded again (D-P7).
        if (!ownerFence.admitWrite(adminId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "Admin is erased; the case is not opened.");
        }
        UUID sharer = origin.map(ModerationCase::ownerUserId).or(() -> spotOwners.findOwner(spotId))
                .orElseThrow(SharerCases::sharerUnknown);
        if (sharer.equals(adminId)) {
            throw new ModerationException(ModerationErrorCode.OWN_SPOT_DECISION,
                    "You shared this spot; another administrator decides about it.");
        }
        if (AccountErasureHandler.ERASED_USER_SENTINEL.equals(sharer) || !ownerFence.admitWrite(sharer)) {
            throw sharerUnknown();
        }
        // Two administrators, or a report about the account at the same moment, end up with one open case.
        targetLock.lock(ModerationTargetType.USER, sharer);
        Instant now = clock.instant();
        Optional<ModerationCase> active = cases.findActiveByTarget(ModerationTargetType.USER, sharer);
        ModerationCase accountCase = active.orElseGet(() -> {
            ModerationCase opened = cases.save(ModerationCase.openAboutSharer(sharer, reason, now));
            outbox.append(ModerationCaseOpenedEvent.of(opened, now));
            return opened;
        });
        links.save(new SharerCaseLink(UUID.randomUUID(), accountCase.id(), origin.map(ModerationCase::id).orElse(null),
                spotId, reason, adminId, active.isEmpty(), now));
        return new Opened(accountCase, active.isEmpty());
    }

    /** The spot a case is about, directly or through the photo it is about. */
    private Optional<UUID> spotOf(ModerationCase spotCase) {
        return spotCase.targetType() == ModerationTargetType.MEDIA
                ? mediaSpots.findSpotOf(spotCase.targetId())
                : Optional.of(spotCase.targetId());
    }

    private ModerationCase requireCase(UUID caseId) {
        return cases.findById(caseId).orElseThrow(() -> new ModerationException(ModerationErrorCode.CASE_NOT_FOUND));
    }

    private static void requireAdmin(boolean callerIsAdmin) {
        if (!callerIsAdmin) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required for a case about the account that shared a spot.");
        }
    }

    private static ModerationException sharerUnknown() {
        return new ModerationException(ModerationErrorCode.SPOT_OWNER_UNKNOWN,
                "Moderation does not know who shared this spot, or their account was deleted.");
    }
}
