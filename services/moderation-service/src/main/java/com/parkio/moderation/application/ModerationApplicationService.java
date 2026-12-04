package com.parkio.moderation.application;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.command.DecideSpotReviewCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.MediaRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.event.ParkingSpotVerifiedEvent;
import com.parkio.moderation.application.port.AppealRepository;
import com.parkio.moderation.application.port.InboxEventRepository;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.ModerationDecisionRepository;
import com.parkio.moderation.application.port.OutboxEventAppender;
import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.application.port.UserReportRepository;
import com.parkio.moderation.application.port.UserViolationRepository;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationDecision;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import com.parkio.moderation.domain.UserViolation;
import com.parkio.moderation.domain.event.AppealCreatedEvent;
import com.parkio.moderation.domain.event.AppealResolvedEvent;
import com.parkio.moderation.domain.event.ModerationCaseOpenedEvent;
import com.parkio.moderation.domain.event.ModerationCaseResolvedEvent;
import com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent;
import com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.moderation.domain.event.UserRestoredEvent;
import com.parkio.moderation.domain.event.UserSuspendedEvent;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Moderation use cases: user reports & appeals, moderator case review/resolution,
 * recording auditable decisions/violations, and idempotent reaction to upstream
 * events. Depends only on domain types and ports (ai-context/01).
 *
 * <p>moderation-service makes the final decisions (ai-context/02) but never mutates
 * other services' data (ai-context/03): penalties are emitted as events for parking,
 * user and gamification services to react to. Role checks happen in presentation.
 */
@Service
@Transactional
public class ModerationApplicationService {

    private static final Logger log = LoggerFactory.getLogger(ModerationApplicationService.class);

    // --- Advisory AI decisioning (ai-context/02): names match ai-validation's enums,
    // carried as strings so unknown future values are tolerated. ---
    private static final String AI_STATUS_FAILED = "FAILED";
    private static final String AI_STATUS_WARNING = "WARNING";
    private static final String AI_RISK_NOT_A_PARKING_SPOT = "NOT_A_PARKING_SPOT";
    /** AiRiskType names that signal a legal/placement risk (mirrors AiRiskType.isLegalRisk). */
    private static final Set<String> LEGAL_RISK_TYPES = Set.of(
            "NO_PARKING_SIGN", "GARAGE_ENTRANCE", "BUS_STOP", "PEDESTRIAN_CROSSING",
            "FIRE_HYDRANT", "SIDEWALK", "TRAFFIC_FLOW_BLOCKING", "PRIVATE_PROPERTY");
    private static final int LEGAL_RISK_MEDIUM_AT = 50;
    private static final int LEGAL_RISK_HIGH_AT = 75;

    private final ModerationCaseRepository cases;
    private final UserReportRepository reports;
    private final AppealRepository appeals;
    private final UserViolationRepository violations;
    private final ModerationDecisionRepository decisions;
    private final OutboxEventAppender outbox;
    private final InboxEventRepository inbox;
    private final ModerationOwnerFence ownerFence;
    private final SpotSubmitterCheck spotSubmitters;
    private final MediaSpotLinkRepository mediaSpots;
    private final SpotReviewFailureRepository spotReviewFailures;
    private final Clock clock;

    public ModerationApplicationService(ModerationCaseRepository cases,
                                        UserReportRepository reports,
                                        AppealRepository appeals,
                                        UserViolationRepository violations,
                                        ModerationDecisionRepository decisions,
                                        OutboxEventAppender outbox,
                                        InboxEventRepository inbox,
                                        ModerationOwnerFence ownerFence,
                                        SpotSubmitterCheck spotSubmitters,
                                        MediaSpotLinkRepository mediaSpots,
                                        SpotReviewFailureRepository spotReviewFailures,
                                        Clock clock) {
        this.cases = cases;
        this.reports = reports;
        this.appeals = appeals;
        this.violations = violations;
        this.decisions = decisions;
        this.outbox = outbox;
        this.inbox = inbox;
        this.ownerFence = ownerFence;
        this.spotSubmitters = spotSubmitters;
        this.mediaSpots = mediaSpots;
        this.spotReviewFailures = spotReviewFailures;
        this.clock = clock;
    }

    // --- User-facing use cases ---

    /** Files a report. Serious reasons open (or feed) a moderation case immediately. */
    public UserReport createReport(CreateReportCommand command) {
        if (!ownerFence.admitWrite(command.reporterUserId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Reporter is erased; report refused.");
        }
        if (command.targetType() == ModerationTargetType.USER
                && !ownerFence.admitWrite(command.targetId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Target user is erased; report refused.");
        }
        if (!command.reason().isReportable()) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "This reason is recorded by moderation only and cannot be reported.");
        }
        if (reports.existsByReporterAndTargetAndReason(command.reporterUserId(), command.targetType(),
                command.targetId(), command.reason())) {
            throw new ModerationException(ModerationErrorCode.DUPLICATE_REPORT,
                    "You have already reported this target for this reason.");
        }
        Instant now = clock.instant();
        UserReport report = UserReport.create(command.reporterUserId(), command.targetType(),
                command.targetId(), command.reason(), command.description(), now);

        if (command.reason().isSerious()) {
            // A report knows the reporter, not the target's owner — owner stays null.
            ModerationCase moderationCase = openOrReuseCase(command.targetType(), command.targetId(),
                    null, command.reason(), now);
            report.linkCase(moderationCase.id());
        }
        // Non-serious reports are recorded only; threshold-based opening is backlog.
        return reports.save(report);
    }

    public List<UserReport> getMyReports(UUID reporterUserId) {
        return reports.findByReporterUserId(reporterUserId);
    }

    /** Files an appeal — only for a RESOLVED case that targeted the appealing user. */
    public Appeal createAppeal(UUID appealUserId, UUID caseId, String note) {
        if (!ownerFence.admitWrite(appealUserId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Appellant is erased; appeal refused.");
        }
        ModerationCase moderationCase = cases.findById(caseId)
                .filter(c -> c.targetsUser(appealUserId))
                .orElseThrow(() -> new ModerationException(ModerationErrorCode.CASE_NOT_FOUND));
        if (!moderationCase.isResolved()) {
            throw new ModerationException(ModerationErrorCode.CASE_NOT_RESOLVED,
                    "Only a resolved case can be appealed.");
        }
        if (!moderationCase.isAppealableBy(appealUserId)) {
            throw new ModerationException(ModerationErrorCode.CASE_NOT_APPEALABLE,
                    "Only a decision against you can be appealed.");
        }
        if (appeals.existsByCaseIdAndAppealUserId(caseId, appealUserId)) {
            throw new ModerationException(ModerationErrorCode.DUPLICATE_APPEAL,
                    "You have already appealed this case.");
        }
        Instant now = clock.instant();
        Appeal appeal = appeals.save(Appeal.create(appealUserId, caseId, note, now));
        outbox.append(AppealCreatedEvent.of(appeal, now));
        return appeal;
    }

    /**
     * The decisions about the user: the newest RESOLVED cases that targeted them (at most
     * {@link ModerationCaseRepository#CASES_ABOUT_USER_LIMIT}), each with the appeal the user
     * already filed against it, if any. Whether one can still be appealed follows
     * {@link ModerationCase#isAppealableBy}, the rule {@link #createAppeal} applies.
     */
    @Transactional(readOnly = true)
    public List<CaseAboutUser> getCasesAboutUser(UUID userId) {
        List<ModerationCase> decisions = cases.findResolvedTargetingUser(userId).stream()
                .filter(c -> c.targetsUser(userId) && c.isResolved())
                .toList();
        if (decisions.isEmpty()) {
            return List.of();
        }
        Map<UUID, Appeal> appealByCase = appeals
                .findByAppealUserIdAndCaseIdIn(userId, decisions.stream().map(ModerationCase::id).toList())
                .stream()
                .collect(Collectors.toMap(Appeal::caseId, Function.identity(), (first, second) -> first));
        return decisions.stream()
                .map(c -> new CaseAboutUser(c, appealByCase.get(c.id())))
                .toList();
    }

    // --- Moderator/admin use cases ---

    public List<ModerationCase> listCases(ModerationStatus status) {
        return status == null ? cases.findRecent() : cases.findByStatus(status);
    }

    public ModerationCase getCase(UUID caseId) {
        return requireCase(caseId);
    }

    public ModerationCase assignCase(UUID caseId, UUID moderatorId) {
        if (!ownerFence.admitWrite(moderatorId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Moderator is erased; assignment refused.");
        }
        ModerationCase moderationCase = requireCase(caseId);
        moderationCase.assignTo(moderatorId, clock.instant());
        return cases.save(moderationCase);
    }

    /**
     * Resolves a case, records the decision/violation, and emits the resulting events. A moderator
     * may not resolve a case about a spot they submitted (#808): {@code OWN_SPOT_DECISION}.
     */
    public ModerationCase resolveCase(ResolveCaseCommand command) {
        ModerationAction action = command.action();
        if (action == ModerationAction.MARK_FILLED) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "MARK_FILLED is not supported; use community verification or claim flows instead.");
        }
        // Defense in depth: account sanctions / trust-score overrides are ADMIN-only,
        // re-checked here independently of the presentation-layer gate. Fail closed.
        if (action.requiresAdmin() && !command.callerIsAdmin()) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required to suspend, restore, or apply trust/score penalties.");
        }
        ModerationCase moderationCase = requireCase(command.caseId());
        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT
                && decidesOnOwnSpot(moderationCase, command.moderatorId())) {
            throw ownSpotDecision();
        }
        return applyResolution(moderationCase, command.moderatorId(), action, command.note(), clock.instant(),
                false);
    }

    /**
     * Decides a spot waiting in the review queue (#808): {@code APPROVE} publishes it,
     * {@code REJECT} rejects it. The decision is recorded like any case resolution (the case,
     * an append-only {@link ModerationDecision} and the resolution events) and reaches
     * parking-service through the same approval / rejection events. It resolves the spot's
     * open case when it has one, and otherwise opens and resolves its
     * {@link ModerationCase#openSpotReview spot review case}, so no case is left open behind it.
     *
     * <p>A moderator may not decide on a spot they submitted (owner decision, #808): parking-service,
     * which owns the spots, is asked first, and the decision is refused with
     * {@code OWN_SPOT_DECISION} before anything is recorded or sent. Publishing the spot would earn
     * its owner the upload reward. When parking-service cannot answer, the decision is refused with
     * {@code PARKING_UNAVAILABLE} instead of being recorded unchecked.
     *
     * <p>A spot that already has a moderator decision is refused ({@code INVALID_CASE_STATE}),
     * so a second moderator or a stale queue page cannot decide it again. The check is not
     * atomic: two decisions made at the same moment (two from the queue, or one from the queue
     * and one on the spot's open case) can both be recorded. parking-service applies them in
     * the order they arrive and ignores a queue decision once the spot has left
     * {@code PENDING_REVIEW}, so the spot ends in one state while the audit keeps both.
     *
     * <p>The audit records the moderator's decision, not its effect: parking-service checks the
     * spot's time to publish when the approval arrives, and fails the spot as stale instead of
     * publishing it when that time has run out. The decision events carry
     * {@code fromReviewQueue = true}. The rejection carries no owner id, like every case not
     * opened from a community rejection: no owner penalty follows.
     */
    public ModerationCase decideSpotReview(DecideSpotReviewCommand command) {
        ModerationAction action = command.action();
        if (action != ModerationAction.APPROVE && action != ModerationAction.REJECT) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "A spot review is decided with APPROVE or REJECT.");
        }
        if (!ownerFence.admitWrite(command.moderatorId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Moderator is erased; decision refused.");
        }
        if (cases.hasSpotDecision(command.spotId())) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "This spot already has a moderation decision.");
        }
        if (spotSubmitters.isSubmittedBy(command.spotId(), command.moderatorId())) {
            throw ownSpotDecision();
        }
        Instant now = clock.instant();
        ModerationCase reviewCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, command.spotId())
                .orElseGet(() -> {
                    ModerationCase opened = cases.save(ModerationCase.openSpotReview(command.spotId(), now));
                    outbox.append(ModerationCaseOpenedEvent.of(opened, now));
                    return opened;
                });
        return applyResolution(reviewCase, command.moderatorId(), action, command.note(), now, true);
    }

    /**
     * Resolves a case, records the decision/violation, and emits the resulting events.
     * {@code fromReviewQueue} marks a spot decision made in the review queue, which
     * parking-service applies only to a spot still waiting in {@code PENDING_REVIEW}.
     */
    private ModerationCase applyResolution(ModerationCase moderationCase, UUID moderatorId,
                                           ModerationAction action, String note, Instant now,
                                           boolean fromReviewQueue) {
        moderationCase.resolve(action, note, now);
        cases.save(moderationCase);
        decisions.save(ModerationDecision.record(moderationCase.id(), moderatorId, action, note, now));
        outbox.append(ModerationCaseResolvedEvent.of(moderationCase, moderatorId, now));

        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT) {
            if (action == ModerationAction.REJECT || action == ModerationAction.MARK_RISKY) {
                outbox.append(ParkingSpotRejectedByModeratorEvent.of(moderationCase.id(),
                        moderationCase.targetId(), moderationCase.ownerUserId(), moderatorId,
                        moderationCase.reason().name(), now, fromReviewQueue));
            } else if (action == ModerationAction.APPROVE) {
                // Approving a spot case is not merely "dismiss the case": the spot may be held
                // in PENDING_REVIEW awaiting exactly this decision, and AI emits only one verdict
                // per spot. Emitting the approval is what lets parking-service publish it (and
                // start its advertised lifetime from now, so the delay costs the owner nothing).
                outbox.append(ParkingSpotApprovedByModeratorEvent.of(moderationCase.id(),
                        moderationCase.targetId(), moderationCase.ownerUserId(), moderatorId,
                        moderationCase.reason().name(), now, fromReviewQueue));
            }
        }

        if (moderationCase.targetType() == ModerationTargetType.USER) {
            if (action == ModerationAction.SUSPEND_USER) {
                outbox.append(UserSuspendedEvent.of(moderationCase.id(), moderationCase.targetId(),
                        moderatorId, now));
            } else if (action == ModerationAction.RESTORE_USER) {
                outbox.append(UserRestoredEvent.of(moderationCase.id(), moderationCase.targetId(),
                        moderatorId, now));
            }
            if (action.isUserPenalty()) {
                if (ownerFence.admitWrite(moderationCase.targetId())) {
                    violations.save(UserViolation.record(moderationCase.targetId(), moderationCase.id(),
                            moderationCase.reason(), moderationCase.severity(), action, now));
                }
            }
        }
        return moderationCase;
    }

    public List<Appeal> listAppeals() {
        return appeals.findRecent();
    }

    /**
     * Resolves an appeal; accepting a suspension appeal restores the user. Reserved to
     * ADMIN: resolving an appeal is the binding reversal of a moderation sanction and
     * can restore a suspended account, so it is an account-level (ADMIN) action, not a
     * moderator content decision. {@code callerIsAdmin} is re-checked here (defense in
     * depth) so the rule holds even if a caller reaches the service directly. Fail closed.
     */
    public Appeal resolveAppeal(UUID appealId, UUID adminId, boolean accepted, String note, boolean callerIsAdmin) {
        if (!callerIsAdmin) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required to resolve appeals.");
        }
        Appeal appeal = appeals.findById(appealId)
                .orElseThrow(() -> new ModerationException(ModerationErrorCode.APPEAL_NOT_FOUND));
        Instant now = clock.instant();
        appeal.resolve(accepted, adminId, note, now);
        appeals.save(appeal);
        outbox.append(AppealResolvedEvent.of(appeal, now));

        if (appeal.isAccepted()) {
            cases.findById(appeal.caseId())
                    .filter(c -> c.targetType() == ModerationTargetType.USER
                            && c.resolutionAction() == ModerationAction.SUSPEND_USER)
                    .ifPresent(c -> outbox.append(
                            UserRestoredEvent.of(c.id(), c.targetId(), adminId, now)));
        }
        return appeal;
    }

    // --- Event handlers (invoked directly for now; a Kafka consumer will call them) ---

    /** A community-rejected spot opens a case for moderator review/audit. */
    public void handleParkingSpotRejected(ParkingSpotRejectedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotRejected")) {
            return;
        }
        // The community rejection carries the spot owner — record it so a later
        // moderator rejection can penalise/notify the owner.
        if (event.ownerUserId() != null && !ownerFence.admitWrite(event.ownerUserId())) {
            return;
        }
        openCaseIfAbsent(ModerationTargetType.PARKING_SPOT, event.parkingSpotId(), event.ownerUserId(),
                ModerationReason.ILLEGAL_OR_RISKY);
    }

    /** An unconfirmed illegal/risky verification opens a case without penalising the owner. */
    public void handleParkingSpotVerified(ParkingSpotVerifiedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotVerified")) {
            return;
        }
        if (event.isIllegalOrRisky()) {
            if (event.ownerUserId() != null && !ownerFence.admitWrite(event.ownerUserId())) {
                return;
            }
            openCaseIfAbsent(ModerationTargetType.PARKING_SPOT, event.parkingSpotId(),
                    event.ownerUserId(), ModerationReason.ILLEGAL_OR_RISKY);
        }
    }

    /** Only content-safety/relevance media rejections are moderation-worthy. */
    public void handleMediaRejected(MediaRejectedEvent event) {
        if (!claimEvent(event.eventId(), "MediaRejected")) {
            return;
        }
        ModerationReason reason = switch (event.validationType() == null ? "" : event.validationType()) {
            case "IMAGE_SAFETY" -> ModerationReason.FAKE_PHOTO;
            case "PARKING_RELEVANCE" -> ModerationReason.NOT_A_PARKING_SPOT;
            default -> null;
        };
        if (reason != null) {
            openCaseIfAbsent(ModerationTargetType.MEDIA, event.mediaId(), null, reason);
        }
    }

    /**
     * Advisory AI result (ai-context/02: AI never decides). A case is opened only when
     * the advisory signal is <em>meaningful</em>: a FAILED / not-a-parking-spot verdict,
     * or a WARNING carrying legal-placement risk. PASSED results — and WARNINGs that are
     * only image-quality concerns — open no case.
     *
     * <p>One photo gets one case (#821). ai-validation reports a spot photo twice: for the upload,
     * with no spot id, and for the spot. A result that names both links the media to its spot,
     * and moves a case the upload's result already opened on the media to that spot. A result for
     * the media alone is about the linked spot when there is one. Only a media object no result
     * has linked to a spot (a standalone media validation) gets a case on the media.
     */
    public void handleAiValidationCompleted(AiValidationCompletedEvent event) {
        if (!claimEvent(event.eventId(), "AiValidationCompleted")) {
            return;
        }
        UUID spotId = spotOfValidatedMedia(event);
        if (spotId != null) {
            moveMediaCaseToSpot(event.mediaId(), spotId);
        }
        aiValidationCase(event).ifPresent(decision -> {
            if (spotId != null) {
                openCaseIfAbsent(ModerationTargetType.PARKING_SPOT, spotId,
                        null, decision.reason(), decision.severity());
            } else {
                openCaseIfAbsent(ModerationTargetType.MEDIA, event.mediaId(),
                        null, decision.reason(), decision.severity());
            }
        });
    }

    /** The spot's review ended in parking-service ({@code REVIEW_FAILED}, #814). Not handled yet. */
    public void handleParkingSpotReviewFailed(ParkingSpotReviewFailedEvent event) {
    }

    // --- Internals ---

    /**
     * Whether the moderator submitted the case's spot. A case opened from a community rejection
     * or verification already carries the spot's owner; any other spot case asks parking-service.
     */
    private boolean decidesOnOwnSpot(ModerationCase spotCase, UUID moderatorId) {
        if (spotCase.ownerUserId() != null) {
            return spotCase.ownerUserId().equals(moderatorId);
        }
        return spotSubmitters.isSubmittedBy(spotCase.targetId(), moderatorId);
    }

    private static ModerationException ownSpotDecision() {
        return new ModerationException(ModerationErrorCode.OWN_SPOT_DECISION,
                "A moderator cannot decide on a spot they submitted; another moderator decides.");
    }

    /**
     * The spot the validated media belongs to: the result's own spot, which is then linked to
     * the media, or else the spot an earlier result linked it to. Null for standalone media.
     */
    private UUID spotOfValidatedMedia(AiValidationCompletedEvent event) {
        if (event.mediaId() == null) {
            return event.parkingSpotId();
        }
        if (event.parkingSpotId() != null) {
            mediaSpots.link(event.mediaId(), event.parkingSpotId(), clock.instant());
            return event.parkingSpotId();
        }
        return mediaSpots.findSpotOf(event.mediaId()).orElse(null);
    }

    /**
     * Moves the open case on the media, if any, to the spot it belongs to (#821). When the spot
     * already has an open case of its own (opened by a report or a community verification, not by
     * this photo's AI result), both stay open and a warning names them: a moderator closes one.
     */
    private void moveMediaCaseToSpot(UUID mediaId, UUID spotId) {
        if (mediaId == null) {
            return;
        }
        cases.findActiveByTarget(ModerationTargetType.MEDIA, mediaId).ifPresent(mediaCase -> {
            Optional<ModerationCase> spotCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spotId);
            if (spotCase.isPresent()) {
                log.warn("Media case stays on the media: its spot already has an open case mediaCaseId={} "
                        + "spotCaseId={} spotId={}", mediaCase.id(), spotCase.get().id(), spotId);
                return;
            }
            mediaCase.moveToSpot(spotId, clock.instant());
            cases.save(mediaCase);
        });
    }

    private ModerationCase openOrReuseCase(ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                                           ModerationReason reason, Instant now) {
        return cases.findActiveByTarget(targetType, targetId)
                .map(existing -> {
                    existing.registerAdditionalReport(now);
                    return cases.save(existing);
                })
                .orElseGet(() -> openCase(targetType, targetId, ownerUserId, reason, reason.defaultSeverity(), now));
    }

    private void openCaseIfAbsent(ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                                  ModerationReason reason) {
        openCaseIfAbsent(targetType, targetId, ownerUserId, reason, reason.defaultSeverity());
    }

    private void openCaseIfAbsent(ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                                  ModerationReason reason, ModerationSeverity severity) {
        if (cases.findActiveByTarget(targetType, targetId).isEmpty()) {
            openCase(targetType, targetId, ownerUserId, reason, severity, clock.instant());
        }
    }

    private ModerationCase openCase(ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                                    ModerationReason reason, ModerationSeverity severity, Instant now) {
        ModerationCase moderationCase = cases.save(
                ModerationCase.open(targetType, targetId, ownerUserId, reason, severity, now));
        outbox.append(ModerationCaseOpenedEvent.of(moderationCase, now));
        return moderationCase;
    }

    /**
     * Maps an advisory AI result to the case it should open, if any. Driven by
     * {@code detectedRiskTypes} and {@code status} (ai-context/02). Returns empty for
     * PASSED results and for WARNINGs that carry no legal/placement risk (e.g. a pure
     * image-quality warning) — those are advisory only and don't warrant a case.
     */
    private Optional<AiCaseDecision> aiValidationCase(AiValidationCompletedEvent event) {
        List<String> risks = event.riskTypesOrEmpty();

        // FAILED, or an explicit "not a parking spot" signal → a serious case.
        if (AI_STATUS_FAILED.equals(event.status()) || risks.contains(AI_RISK_NOT_A_PARKING_SPOT)) {
            return Optional.of(new AiCaseDecision(ModerationReason.NOT_A_PARKING_SPOT, ModerationSeverity.HIGH));
        }

        // WARNING with legal/placement risk → a lower-severity case for review.
        if (AI_STATUS_WARNING.equals(event.status())) {
            boolean hasLegalRiskFlag = risks.stream().anyMatch(LEGAL_RISK_TYPES::contains);
            boolean highLegalRiskScore = event.legalRiskScore() >= LEGAL_RISK_MEDIUM_AT;
            if (hasLegalRiskFlag || highLegalRiskScore) {
                ModerationSeverity severity =
                        (hasLegalRiskFlag || highLegalRiskScore && event.legalRiskScore() >= LEGAL_RISK_HIGH_AT)
                                ? ModerationSeverity.MEDIUM : ModerationSeverity.LOW;
                return Optional.of(new AiCaseDecision(ModerationReason.ILLEGAL_OR_RISKY, severity));
            }
        }

        return Optional.empty();
    }

    private record AiCaseDecision(ModerationReason reason, ModerationSeverity severity) {
    }

    private ModerationCase requireCase(UUID caseId) {
        return cases.findById(caseId)
                .orElseThrow(() -> new ModerationException(ModerationErrorCode.CASE_NOT_FOUND));
    }

    private boolean claimEvent(UUID eventId, String eventType) {
        return inbox.tryClaim(eventId, eventType, clock.instant());
    }
}
