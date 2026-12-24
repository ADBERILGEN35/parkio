package com.parkio.moderation.application;

import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.command.DecideSpotReviewCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.event.AccountSuspendedEvent;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.MediaRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.moderation.application.event.ParkingSpotEndedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.event.ParkingSpotVerifiedEvent;
import com.parkio.moderation.application.port.AppealRepository;
import com.parkio.moderation.application.port.CaseTargetLock;
import com.parkio.moderation.application.port.InboxEventRepository;
import com.parkio.moderation.application.port.MediaSpotLinkRepository;
import com.parkio.moderation.application.port.ModerationOwnerFence;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.ModerationDecisionRepository;
import com.parkio.moderation.application.port.OutboxEventAppender;
import com.parkio.moderation.application.port.SpotEndingRepository;
import com.parkio.moderation.application.port.SpotModerationLock;
import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.application.port.UserReportRepository;
import com.parkio.moderation.application.port.UserViolationRepository;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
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
import com.parkio.moderation.domain.event.ModerationDecisionReversedEvent;
import com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent;
import com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.moderation.domain.event.UserRestoredEvent;
import com.parkio.moderation.domain.event.UserSuspendedEvent;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.domain.exception.ModerationRateLimitedException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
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
    /**
     * The closest existing reason for an admin-panel suspension, whose own reason is free text kept
     * in auth-service's audit (no new value: older images and released clients must read the case).
     */
    static final ModerationReason ADMIN_PANEL_SUSPENSION_REASON = ModerationReason.ABUSE_REPORT;
    /** parking-service's events for a published spot that ended while it lived. */
    public static final String SPOT_EXPIRED = "ParkingSpotExpired";
    public static final String SPOT_MARKED_FILLED = "ParkingSpotMarkedFilled";
    public static final String SPOT_CLAIMED = "ParkingSpotClaimed";
    /** Length of spot_review_failures.reason and moderation_cases.expiry_reason (V17). */
    private static final int REVIEW_FAILURE_REASON_MAX_LENGTH = 64;
    /** parking-service's review failure reason for a spot whose publishable deadline passed before it was published. */
    static final String STALE_BEFORE_PUBLICATION = "STALE_BEFORE_PUBLICATION";
    /** Why the review of a spot ended whose photo the automatic check refused. */
    static final String AI_REJECTED = "AI_REJECTED";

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
    private final SpotModerationLock spotLock;
    private final CaseTargetLock targetLock;
    private final SpotOwners spotOwners;
    private final SpotEndingRepository spotEndings;
    private final AppealSettings appealSettings;
    private final ReportSettings reportSettings;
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
                                        SpotModerationLock spotLock,
                                        CaseTargetLock targetLock,
                                        SpotOwners spotOwners,
                                        SpotEndingRepository spotEndings,
                                        AppealSettings appealSettings,
                                        ReportSettings reportSettings,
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
        this.spotLock = spotLock;
        this.targetLock = targetLock;
        this.spotOwners = spotOwners;
        this.spotEndings = spotEndings;
        this.appealSettings = appealSettings;
        this.reportSettings = reportSettings;
        this.clock = clock;
    }

    // --- User-facing use cases ---

    /**
     * Files a report. Serious reasons open (or feed) a moderation case immediately. Users file through
     * {@link ReportIntake}, which checks a reported spot with parking-service before this runs.
     *
     * <p>Owner decision D-P6: a user files at most {@link ReportSettings#maxReports()} reports in
     * {@link ReportSettings#window()} ({@code 429 RATE_LIMITED} with the wait), and a spot that ended can be
     * reported for {@link ReportSettings#endedSpotWindow()} after its recorded end
     * ({@code SPOT_REPORT_WINDOW_CLOSED} later). No other service is asked whether a reported account or photo
     * exists: a report naming an id nobody knows opens a case that staff dismiss, and the limit bounds how
     * many one user can open.
     */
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
        // Counted under the reporter's lock, so reports of one user at once are counted one after the other.
        // Taken before any case target lock, and only here, so the two kinds of lock never wait on each other.
        reports.lockReporter(command.reporterUserId());
        Instant now = clock.instant();
        refuseOverReportLimit(command.reporterUserId(), now);
        if (command.targetType() == ModerationTargetType.USER
                && command.targetId().equals(command.reporterUserId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "You cannot report your own account.");
        }
        if (command.targetType() == ModerationTargetType.PARKING_SPOT
                && spotOwners.isOwnedBy(command.targetId(), command.reporterUserId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "You cannot report a spot you shared.");
        }
        if (command.targetType() == ModerationTargetType.MEDIA && mediaSpots.findSpotOf(command.targetId())
                .filter(spot -> spotOwners.isOwnedBy(spot, command.reporterUserId())).isPresent()) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "You cannot report a photo of a spot you shared.");
        }
        if (command.targetType() == ModerationTargetType.PARKING_SPOT) {
            refuseLongEndedSpot(command.targetId(), now);
        }
        if (reports.existsByReporterAndTargetAndReason(command.reporterUserId(), command.targetType(),
                command.targetId(), command.reason())) {
            throw new ModerationException(ModerationErrorCode.DUPLICATE_REPORT,
                    "You have already reported this target for this reason.");
        }
        UserReport report = UserReport.create(command.reporterUserId(), command.targetType(),
                command.targetId(), command.reason(), command.description(), now);

        if (command.reason().isSerious()) {
            // Two serious reports about one target at once must not both open a case, or both count.
            lockTarget(command.targetType(), command.targetId());
            // One reporter counts once on a case, whatever reasons they pick.
            Optional<ModerationCase> active = cases.findActiveByTarget(command.targetType(), command.targetId());
            if (active.isPresent() && reports.existsByReporterAndCaseId(command.reporterUserId(), active.get().id())) {
                throw new ModerationException(ModerationErrorCode.DUPLICATE_REPORT,
                        "You have already reported this target; its case is still open.");
            }
        }
        // A spot whose review ended is never published: a case about it could take no decision.
        if (command.reason().isSerious() && !spotReviewEnded(command.targetType(), command.targetId())) {
            // A report knows the reporter, not the target's owner — owner stays null.
            ModerationCase moderationCase = openOrReuseCase(command.targetType(), command.targetId(),
                    null, command.reason(), now);
            report.linkCase(moderationCase.id());
        }
        // Non-serious reports are recorded only; threshold-based opening is backlog.
        return reports.save(report);
    }

    /**
     * Refuses a user who already filed the most reports the report window allows, before anyone is asked
     * anything about the report. Reads only; {@link #createReport} counts again under the reporter's lock.
     */
    @Transactional(readOnly = true)
    public void refuseOverReportLimit(UUID reporterUserId) {
        refuseOverReportLimit(reporterUserId, clock.instant());
    }

    /**
     * At most {@link ReportSettings#maxReports()} reports in {@link ReportSettings#window()} (owner decision
     * D-P6). The answer says when the oldest of those reports leaves the window, which makes room for one.
     */
    private void refuseOverReportLimit(UUID reporterUserId, Instant now) {
        reports.findNthNewestReportTimeSince(reporterUserId, now.minus(reportSettings.window()),
                        reportSettings.maxReports())
                .ifPresent(oldestCounted -> {
                    throw new ModerationRateLimitedException("You filed " + reportSettings.maxReports()
                            + " reports in " + reportSettings.window() + "; try again later.",
                            Duration.between(now, oldestCounted.plus(reportSettings.window())));
                });
    }

    /**
     * A spot that ended can still be reported for {@link ReportSettings#endedSpotWindow()} after it ended, so a
     * driver who finds a fake spot that just expired can say so (owner decision D-P6); later it cannot.
     */
    private void refuseLongEndedSpot(UUID parkingSpotId, Instant now) {
        SpotEndingRepository.SpotEnding ending = spotEndings.findBySpotIds(List.of(parkingSpotId)).get(parkingSpotId);
        if (ending != null && !now.isBefore(ending.endedAt().plus(reportSettings.endedSpotWindow()))) {
            throw new ModerationException(ModerationErrorCode.SPOT_REPORT_WINDOW_CLOSED,
                    "The spot ended too long ago to be reported.");
        }
    }

    public List<UserReport> getMyReports(UUID reporterUserId) {
        return reports.findByReporterUserId(reporterUserId);
    }

    /**
     * Files an appeal against a decision that costs the appellant: a penalty on their account, or
     * the rejection of a spot whose recorded owner they are, within the appeal window
     * ({@link ModerationCase#isAppealableBy}, the rule the list of decisions applies). A case that
     * is not a decision about them is not found.
     */
    public Appeal createAppeal(UUID appealUserId, UUID caseId, String note) {
        if (!ownerFence.admitWrite(appealUserId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Appellant is erased; appeal refused.");
        }
        ModerationCase moderationCase = cases.findById(caseId)
                .filter(c -> c.isDecisionAbout(appealUserId))
                .orElseThrow(() -> new ModerationException(ModerationErrorCode.CASE_NOT_FOUND));
        if (!moderationCase.isResolved()) {
            throw new ModerationException(ModerationErrorCode.CASE_NOT_RESOLVED,
                    "Only a resolved case can be appealed.");
        }
        if (!moderationCase.isAppealableBy(appealUserId, clock.instant(), appealSettings.window())) {
            throw new ModerationException(ModerationErrorCode.CASE_NOT_APPEALABLE,
                    "Only a decision against you can be appealed, within the appeal window.");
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
     * The decisions about the user (at most {@link ModerationCaseRepository#CASES_ABOUT_USER_LIMIT},
     * newest first): the RESOLVED cases about their account, and the rejections of spots whose
     * recorded owner they are. Each comes with the appeal the user already filed against it, if any,
     * and its appeal deadline. Whether one can still be appealed follows
     * {@link ModerationCase#isAppealableBy}, the rule {@link #createAppeal} applies.
     */
    @Transactional(readOnly = true)
    public List<CaseAboutUser> getCasesAboutUser(UUID userId) {
        List<ModerationCase> decisions = cases.findDecisionsAbout(userId).stream()
                .filter(c -> c.isResolved() && c.isDecisionAbout(userId))
                .toList();
        if (decisions.isEmpty()) {
            return List.of();
        }
        Map<UUID, Appeal> appealByCase = appeals
                .findByAppealUserIdAndCaseIdIn(userId, decisions.stream().map(ModerationCase::id).toList())
                .stream()
                .collect(Collectors.toMap(Appeal::caseId, Function.identity(), (first, second) -> first));
        Instant now = clock.instant();
        return decisions.stream()
                .map(c -> {
                    Appeal appeal = appealByCase.get(c.id());
                    boolean appealable = appeal == null && c.isAppealableBy(userId, now, appealSettings.window());
                    return new CaseAboutUser(c, appeal, appealable, c.appealDeadline(appealSettings.window()));
                })
                .toList();
    }

    // --- Moderator/admin use cases ---

    /**
     * A page of cases for staff. Without a status, still-open cases come first. A still-open status
     * asked without paging returns every such case, so no waiting case is cut off; any other list is
     * paged ({@link ModerationCaseRepository#STAFF_LIST_DEFAULT_SIZE} per page by default and at most).
     */
    @Transactional(readOnly = true)
    public List<ModerationCase> listCases(ModerationStatus status, Integer page, Integer size) {
        if (status != null && !status.isTerminal() && page == null && size == null) {
            return cases.findByStatus(status);
        }
        int pageIndex = pageIndex(page);
        int pageSize = pageSize(size);
        return status == null ? cases.findRecent(pageIndex, pageSize) : cases.findByStatus(status, pageIndex, pageSize);
    }

    public ModerationCase getCase(UUID caseId) {
        return requireCase(caseId);
    }

    /**
     * A page of the reports that fed the case, newest first, for staff: with reporter, reason and text.
     * Who reported a moderator is not theirs to read: a case about the caller's own account is refused
     * ({@code OWN_CASE_DECISION}, a super admin excepted) and one about their own spot or a photo of it
     * ({@code OWN_SPOT_DECISION}), as taking or deciding it is. Unlike taking it, reading fails closed:
     * when parking-service cannot say who submitted the spot, {@code PARKING_UNAVAILABLE}. Runs without
     * a transaction, so that call holds no connection; each read opens its own.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public List<UserReport> listCaseReports(UUID caseId, UUID viewerId, boolean viewerIsSuperAdmin,
                                            Integer page, Integer size) {
        ModerationCase moderationCase = requireCase(caseId);
        refuseOwnAccountCase(moderationCase, viewerId, viewerIsSuperAdmin);
        if (concernsOwnSpot(moderationCase, viewerId, false)) {
            throw ownSpotDecision();
        }
        return reports.findByCaseId(caseId, pageIndex(page), pageSize(size));
    }

    /**
     * A page of reports for staff, newest first. With {@code withoutCaseOnly}, only the reports that
     * opened or fed no case: those with a reason that opens no case, and those about a spot whose
     * review had ended. Reports about the viewer's own account (unless a super admin views) and about
     * spots moderation knows to be theirs, or photos of them, are left out. A report about a spot or a
     * photo whose owner moderation cannot tell is listed with its reporter withheld, unless a super
     * admin views: the viewer might be its owner. {@link #listCaseReports} shows it in full once
     * parking-service settles who owns the spot.
     */
    @Transactional(readOnly = true)
    public List<StaffListedReport> listReports(boolean withoutCaseOnly, UUID viewerId, boolean viewerIsSuperAdmin,
                                        Integer page, Integer size) {
        return reports.findRecent(withoutCaseOnly, viewerId, !viewerIsSuperAdmin, pageIndex(page), pageSize(size))
                .stream()
                .map(listed -> new StaffListedReport(listed.report(), listed.ownerUnknown() && !viewerIsSuperAdmin))
                .toList();
    }

    public ModerationCase assignCase(UUID caseId, UUID moderatorId) {
        return assignCase(caseId, moderatorId, false);
    }

    public ModerationCase assignCase(UUID caseId, UUID moderatorId, boolean callerIsSuperAdmin) {
        return assignCase(caseId, moderatorId, callerIsSuperAdmin, false);
    }

    /**
     * Assigns the case to the moderator. A case about their own account is refused unless the caller
     * is a super admin, and one about their own spot or a photo of it is refused when its owner can
     * be told; when parking-service cannot answer, the take goes through and the decision checks.
     * A case another moderator holds is refused with {@code CASE_ASSIGNED} unless {@code takeOver}.
     */
    public ModerationCase assignCase(UUID caseId, UUID moderatorId, boolean callerIsSuperAdmin,
                                     boolean takeOver) {
        if (!ownerFence.admitWrite(moderatorId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Moderator is erased; assignment refused.");
        }
        ModerationCase moderationCase = requireCase(caseId);
        refuseOwnAccountCase(moderationCase, moderatorId, callerIsSuperAdmin);
        if (concernsOwnSpot(moderationCase, moderatorId, true)) {
            throw ownSpotDecision();
        }
        moderationCase.assignTo(moderatorId, takeOver, clock.instant());
        return cases.save(moderationCase);
    }

    /**
     * Resolves a case, records the decision/violation, and emits the resulting events. A moderator
     * may not resolve a case about a spot they submitted (#808): {@code OWN_SPOT_DECISION}. A case
     * whose spot's review ended in parking-service takes no decision (#814): {@code CASE_EXPIRED},
     * whatever the action, before parking-service is asked anything. An erased moderator's decision is
     * refused: {@code FORBIDDEN}. An account action on a case about an erased account is refused:
     * {@code INVALID_CASE_STATE}. Nobody decides a case about their own account except a super admin, who may
     * not suspend themselves either: {@code OWN_CASE_DECISION}.
     */
    public ModerationCase resolveCase(ResolveCaseCommand command) {
        ModerationAction action = command.action();
        if (action.isRetired()) {
            // Stored decisions with these actions still load, are listed and stay appealable.
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE, action
                    + " is not supported; reject the spot, or use community verification or claim flows instead.");
        }
        // Defense in depth: account sanctions / trust-score overrides are ADMIN-only,
        // re-checked here independently of the presentation-layer gate. Fail closed.
        if (action.requiresAdmin() && !command.callerIsAdmin()) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required to suspend, restore, or apply trust/score penalties.");
        }
        // An erased staff member is not recorded as the decider again (D-P7), as their take is refused. The fence
        // comes before every lock this decision takes.
        if (!ownerFence.admitWrite(command.moderatorId())) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "Moderator is erased; decision refused.");
        }
        ModerationCase moderationCase = requireCase(command.caseId());
        moderationCase.ensureNotExpired();
        if (!action.appliesTo(moderationCase.targetType())) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    action + " has no effect on a case about a " + moderationCase.targetType()
                            + "; choose an action for this kind of target.");
        }
        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT) {
            refuseIfSpotReviewEnded(moderationCase.targetId());
        }
        refuseOwnAccountCase(moderationCase, command.moderatorId(), command.callerIsSuperAdmin());
        if (action == ModerationAction.SUSPEND_USER && moderationCase.targetsUser(command.moderatorId())) {
            // As in the admin panel, not even a super admin suspends their own account: they could not sign in to
            // undo it. auth-service would refuse the last one, and the case would say something else happened.
            throw new ModerationException(ModerationErrorCode.OWN_CASE_DECISION,
                    "Nobody can suspend their own account; another super admin decides.");
        }
        refuseOwnSpotDecision(moderationCase, command.moderatorId());
        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT) {
            // The spot's review may have failed while parking-service answered. Under the spot's
            // lock, the failure either waits for this decision or this decision sees it.
            spotLock.lock(moderationCase.targetId());
            refuseIfSpotReviewEnded(moderationCase.targetId());
        }
        if (moderationCase.targetType() == ModerationTargetType.USER && action.requiresAdmin()) {
            // An erased account is not suspended, restored or penalised (D-P7): a case erasure left open names the
            // sentinel, and one whose id was written back before erasure raised the case version still names the
            // erased id. Staff can still dismiss either. The owner fence comes before the account's lock, as in
            // every use case that takes both: an erasure waiting for the fence can then never sit between them.
            if (AccountErasureHandler.ERASED_USER_SENTINEL.equals(moderationCase.targetId())
                    || !ownerFence.admitWrite(moderationCase.targetId())) {
                throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                        "The account was erased; it can no longer be suspended, restored or penalised.");
            }
            if (action == ModerationAction.SUSPEND_USER || action == ModerationAction.RESTORE_USER) {
                // An accepted appeal reads the account's latest suspension or restore under this lock (D-A5).
                lockTarget(ModerationTargetType.USER, moderationCase.targetId());
            }
        }
        return applyResolution(moderationCase, command.moderatorId(), action, command.note(), clock.instant(),
                false);
    }

    /**
     * Decides a spot waiting in the review queue (#808): {@code APPROVE} publishes it,
     * {@code REJECT} rejects it. The decision is recorded like any case resolution (the case,
     * an append-only {@link ModerationDecision} and the resolution events) and reaches
     * parking-service through the same approval / rejection events. It resolves the spot's
     * open case when one is open and no user report fed it, and otherwise opens and resolves its
     * {@link ModerationCase#openSpotReview spot review case}. A case users reported stays open for
     * staff: the queue shows nothing about reports, so its decision must not dismiss them.
     *
     * <p>A moderator may not decide on a spot they submitted (owner decision, #808): parking-service,
     * which owns the spots, is asked first, and the decision is refused with
     * {@code OWN_SPOT_DECISION} before anything is recorded or sent. Publishing the spot would earn
     * its owner the upload reward. When parking-service cannot answer, the decision is refused with
     * {@code PARKING_UNAVAILABLE} instead of being recorded unchecked.
     *
     * <p>A spot whose review already ended in parking-service ({@code ParkingSpotReviewFailed},
     * #814) is refused with {@code CASE_EXPIRED}: it is never published, and parking-service
     * would ignore the decision.
     *
     * <p>A spot that already has a moderator decision is refused ({@code INVALID_CASE_STATE}),
     * so a second moderator or a stale queue page cannot decide it again. The check is repeated
     * under the spot's lock, which every decision on the spot takes, so a queue decision that waited
     * there while another decision on the spot committed is refused too. A later decision on a case
     * users reported is not refused this way: staff may still take a published spot down.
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
        refuseIfSpotReviewEnded(command.spotId());
        SpotSubmitterCheck.Answer submitter = spotSubmitters.check(command.spotId(), command.moderatorId());
        if (submitter == SpotSubmitterCheck.Answer.UNKNOWN_SPOT) {
            throw new ModerationException(ModerationErrorCode.SPOT_NOT_FOUND,
                    "parking-service does not know this spot; there is nothing to decide.");
        }
        if (submitter == SpotSubmitterCheck.Answer.SUBMITTED) {
            throw ownSpotDecision();
        }
        // The spot's review may have failed, or another decision committed, while parking-service
        // answered or this waited for the lock (see resolveCase); under the lock both checks are exact.
        spotLock.lock(command.spotId());
        refuseIfSpotReviewEnded(command.spotId());
        if (cases.hasSpotDecision(command.spotId())) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "This spot already has a moderation decision.");
        }
        Instant now = clock.instant();
        ModerationCase reviewCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, command.spotId())
                .filter(openCase -> !reports.existsByCaseId(openCase.id()))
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
        boolean spotRejection = moderationCase.targetType() == ModerationTargetType.PARKING_SPOT
                && action.isSpotRejection();
        if (spotRejection && !fromReviewQueue && moderationCase.ownerUserId() == null) {
            // The owner pays for a moderator's rejection through a case, whatever opened it, and
            // may appeal it: name them from parking-service's ParkingSpotCreated copy.
            spotOwners.findOwner(moderationCase.targetId()).ifPresent(moderationCase::recordOwner);
        }
        cases.save(moderationCase);
        decisions.save(ModerationDecision.record(moderationCase.id(), moderatorId, action, note, now));
        UUID publishedTarget = moderationCase.targetType() == ModerationTargetType.USER
                ? publishedUserId(moderationCase.targetId()) : moderationCase.targetId();
        outbox.append(ModerationCaseResolvedEvent.of(moderationCase, publishedTarget, moderatorId, now,
                moderationCase.isAppealableBy(moderationCase.appellant(), now, appealSettings.window())));

        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT) {
            // An erased owner is named by nobody (D-P7): the decision then names no owner, as one from the review
            // queue does, so nobody is charged or told.
            UUID owner = isErasedUser(moderationCase.ownerUserId()) ? null : moderationCase.ownerUserId();
            if (spotRejection) {
                // A rejection in the review queue is a quality gate on an unpublished spot: it names
                // no owner, so it costs nobody anything.
                outbox.append(ParkingSpotRejectedByModeratorEvent.of(moderationCase.id(),
                        moderationCase.targetId(), fromReviewQueue ? null : owner,
                        moderatorId, moderationCase.reason().name(), now, fromReviewQueue));
            } else if (action == ModerationAction.APPROVE) {
                // Approving a spot case is not merely "dismiss the case": the spot may be held
                // in PENDING_REVIEW awaiting exactly this decision, and AI emits only one verdict
                // per spot. Emitting the approval is what lets parking-service publish it (and
                // start its advertised lifetime from now, so the delay costs the owner nothing).
                outbox.append(ParkingSpotApprovedByModeratorEvent.of(moderationCase.id(),
                        moderationCase.targetId(), owner, moderatorId,
                        moderationCase.reason().name(), now, fromReviewQueue));
            }
        }

        if (moderationCase.targetType() == ModerationTargetType.USER) {
            if (action == ModerationAction.SUSPEND_USER) {
                outbox.append(UserSuspendedEvent.of(moderationCase.id(), moderationCase.targetId(),
                        moderatorId, now, moderationCase.reason().name()));
            } else if (action == ModerationAction.RESTORE_USER) {
                // An explicit restore of the account (D-A5): it names no case, as an admin-panel restore does,
                // so it lifts the suspension in force whatever decision set it.
                outbox.append(UserRestoredEvent.of(UserRestoredEvent.NO_CASE, moderationCase.targetId(),
                        moderatorId, now, moderationCase.reason().name()));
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

    /**
     * A page of appeals for staff: without a status, the OPEN ones first, then the rest, newest first within
     * each; with a status, only the appeals with it, newest first.
     */
    @Transactional(readOnly = true)
    public List<Appeal> listAppeals(AppealStatus status, Integer page, Integer size) {
        return status == null
                ? appeals.findRecent(pageIndex(page), pageSize(size))
                : appeals.findByStatus(status, pageIndex(page), pageSize(size));
    }

    private static int pageIndex(Integer page) {
        return page == null ? 0 : Math.max(0, page);
    }

    private static int pageSize(Integer size) {
        int max = ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE;
        return size == null ? max : Math.min(Math.max(1, size), max);
    }

    /**
     * Resolves an appeal. Accepting one reverses the decision: {@code ModerationDecisionReversed}
     * tells the services that applied its cost to give it back (unless
     * {@code parkio.moderation.appeal.reversal-enabled=false}), and a suspension that is the one in
     * force on this service's record is lifted through {@code UserRestored} with the case id (D-A5).
     * An older suspension's appeal accepted while a newer one is in force, or after the account was
     * restored, lifts nothing: the account stays as it is. {@code AppealResolved} says which
     * ({@code accountRestored}, C3 amendment "Appeal outcome"), from the same check. Reserved to
     * ADMIN: resolving an appeal is the binding reversal of a moderation sanction and
     * can restore a suspended account, so it is an account-level (ADMIN) action, not a
     * moderator content decision. {@code callerIsAdmin} is re-checked here (defense in
     * depth) so the rule holds even if a caller reaches the service directly. Fail closed.
     */
    public Appeal resolveAppeal(UUID appealId, UUID adminId, boolean accepted, String note, boolean callerIsAdmin) {
        return resolveAppeal(appealId, adminId, accepted, note, callerIsAdmin, false);
    }

    /**
     * As {@link #resolveAppeal(UUID, UUID, boolean, String, boolean)}; an admin's own appeal is
     * refused ({@code OWN_CASE_DECISION}) unless the caller is a super admin.
     */
    public Appeal resolveAppeal(UUID appealId, UUID adminId, boolean accepted, String note, boolean callerIsAdmin,
                                boolean callerIsSuperAdmin) {
        if (!callerIsAdmin) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN,
                    "Admin role required to resolve appeals.");
        }
        // An erased admin is not recorded as the appeal's resolver again (D-P7).
        if (!ownerFence.admitWrite(adminId)) {
            throw new ModerationException(ModerationErrorCode.FORBIDDEN, "Admin is erased; decision refused.");
        }
        Appeal appeal = appeals.findById(appealId)
                .orElseThrow(() -> new ModerationException(ModerationErrorCode.APPEAL_NOT_FOUND));
        if (appeal.appealUserId().equals(adminId) && !callerIsSuperAdmin) {
            throw new ModerationException(ModerationErrorCode.OWN_CASE_DECISION,
                    "An admin cannot resolve their own appeal; another admin decides.");
        }
        Instant now = clock.instant();
        appeal.resolve(accepted, adminId, note, now);
        appeals.save(appeal);
        Optional<ModerationCase> appealed = appeal.isAccepted() ? cases.findById(appeal.caseId()) : Optional.empty();
        // The ids the events name for the appellant and an account case's target: the sentinel once erased (D-P7).
        UUID appellant = publishedUserId(appeal.appealUserId());
        UUID reversedTarget = appealed.map(reversed -> reversed.targetType() == ModerationTargetType.USER
                ? publishedUserId(reversed.targetId()) : reversed.targetId()).orElse(null);
        // D-A5: only the suspension in force is lifted. AppealResolved says whether it was, from this one check,
        // exactly when UserRestored with the case id goes out below (C3 amendment "Appeal outcome"). An erased
        // account has no suspension left to lift (D-P7).
        boolean restoresAccount = appealed
                .filter(reversed -> reversed.targetType() == ModerationTargetType.USER
                        && reversed.resolutionAction() == ModerationAction.SUSPEND_USER
                        && !AccountErasureHandler.ERASED_USER_SENTINEL.equals(reversedTarget)
                        && isSuspensionInForce(reversed))
                .isPresent();
        outbox.append(AppealResolvedEvent.of(appeal, appellant, restoresAccount, now));

        appealed.ifPresent(reversed -> {
            // An appeal is stored only against a decision that cost its appellant something.
            if (appealSettings.reversalEnabled() && reversed.resolutionAction() != null) {
                outbox.append(ModerationDecisionReversedEvent.of(appeal, reversed, appellant, reversedTarget, now));
            }
            if (restoresAccount) {
                outbox.append(UserRestoredEvent.of(reversed.id(), reversed.targetId(), adminId, now,
                        reversed.reason().name()));
            }
        });
        return appeal;
    }

    /**
     * The id an event names for a user (D-P7): the sentinel when the user was erased, never their id. A row an
     * earlier erasure left behind can still name an erased user (an id written back before erasure raised the
     * version, which the erasure backfill moves), and nothing this service sends names them again. The tombstones
     * are read without the fence's lock. An erasure that commits after this read and before the decision raised
     * the version of the case or appeal the id came from, so the decision fails its version check and sends
     * nothing. One that commits after the decision finds the event already ordered before it, like that of any
     * decision made a moment earlier.
     */
    private UUID publishedUserId(UUID userId) {
        return isErasedUser(userId) ? AccountErasureHandler.ERASED_USER_SENTINEL : userId;
    }

    /** Whether {@code userId} is the sentinel or the id of an erased user; null is neither. */
    private boolean isErasedUser(UUID userId) {
        return userId != null && (AccountErasureHandler.ERASED_USER_SENTINEL.equals(userId)
                || !ownerFence.erasedAmong(List.of(userId)).isEmpty());
    }

    /**
     * Whether the suspension is the one in force on this service's record (D-A5): the account's last
     * decision on its status, so neither a newer suspension (a moderator's, or one from the admin panel
     * recorded as a case) nor a moderator's restore came after it. Once accepted, its appeal leaves it the
     * last decision, so an older suspension's appeal accepted later lifts nothing; a case is appealed once.
     * Read under the account's lock, which suspending, restoring and recording an admin-panel suspension
     * take, so a decision on the account made at the same moment is either seen here or comes after this
     * appeal. Restores made in the admin panel are not recorded here: an appeal accepted after one still
     * sends {@code UserRestored}, for an account that is already active.
     */
    private boolean isSuspensionInForce(ModerationCase suspension) {
        lockTarget(ModerationTargetType.USER, suspension.targetId());
        return cases.findLatestAccountStatusDecision(suspension.targetId())
                .map(latest -> latest.id().equals(suspension.id()))
                .orElse(false);
    }

    /** The cases the appeals are about, by case id, so staff decide an appeal with the decision in view. */
    @Transactional(readOnly = true)
    public Map<UUID, ModerationCase> casesOfAppeals(Collection<Appeal> listed) {
        List<UUID> ids = listed.stream().map(Appeal::caseId).distinct().toList();
        return cases.findAllById(ids).stream()
                .collect(Collectors.toMap(ModerationCase::id, Function.identity()));
    }

    /**
     * The status of each case the given reports fed, by case id, read at once for the whole list (one read, never
     * one per report), so each report can say whether its case is still open; reports that fed no case add
     * nothing, and a list without a case reads nothing.
     */
    @Transactional(readOnly = true)
    public Map<UUID, ModerationStatus> caseStatusesOf(Collection<UserReport> listed) {
        List<UUID> ids = listed.stream().map(UserReport::caseId).filter(Objects::nonNull).distinct().toList();
        if (ids.isEmpty()) {
            return Map.of();
        }
        return cases.findAllById(ids).stream()
                .collect(Collectors.toMap(ModerationCase::id, ModerationCase::status));
    }

    /**
     * How the spots of the given cases ended, by spot id, for the spot cases among them whose spot
     * ended while it was published: such a case stays open and decidable.
     */
    @Transactional(readOnly = true)
    public Map<UUID, SpotEndingRepository.SpotEnding> spotEndingsOf(Collection<ModerationCase> listed) {
        List<UUID> spots = listed.stream()
                .filter(c -> c.targetType() == ModerationTargetType.PARKING_SPOT)
                .map(ModerationCase::targetId)
                .distinct()
                .toList();
        return spots.isEmpty() ? Map.of() : spotEndings.findBySpotIds(spots);
    }

    /**
     * The given user ids whose account was erased, read at once: staff answers show them as the erased-account
     * sentinel (owner decision D-P7), also where an erasure before that rule left a staff id stored.
     */
    @Transactional(readOnly = true)
    public Set<UUID> erasedAmong(Collection<UUID> userIds) {
        return userIds.isEmpty() ? Set.of() : ownerFence.erasedAmong(userIds);
    }

    /** Who decided each of the given cases, by case id, for staff; cases nobody decided are absent. */
    @Transactional(readOnly = true)
    public Map<UUID, UUID> decidersOf(Collection<ModerationCase> listed) {
        List<UUID> decided = listed.stream()
                .filter(c -> c.resolutionAction() != null)
                .map(ModerationCase::id)
                .distinct()
                .toList();
        return decided.isEmpty() ? Map.of() : decisions.findDeciders(decided);
    }

    /**
     * The given cases whose approval came too late to publish their spot, by case id: the case approved the
     * spot, and parking-service then ended the spot's review because its publishable deadline had passed
     * ({@code STALE_BEFORE_PUBLICATION}), so the spot was never published.
     */
    @Transactional(readOnly = true)
    public Set<UUID> lateApprovalsOf(Collection<ModerationCase> listed) {
        List<ModerationCase> approvals = listed.stream()
                .filter(c -> c.targetType() == ModerationTargetType.PARKING_SPOT
                        && c.resolutionAction() == ModerationAction.APPROVE)
                .toList();
        if (approvals.isEmpty()) {
            return Set.of();
        }
        Map<UUID, String> failures = spotReviewFailures.findReasons(
                approvals.stream().map(ModerationCase::targetId).distinct().toList());
        return approvals.stream()
                .filter(c -> STALE_BEFORE_PUBLICATION.equals(failures.get(c.targetId())))
                .map(ModerationCase::id)
                .collect(Collectors.toSet());
    }

    // --- Event handlers (called by the Kafka consumers in infrastructure/messaging) ---

    /**
     * An account suspended in the admin panel (auth-service) becomes a decided case about the
     * account, so the user can read and appeal it like any other decision: {@code SUSPEND_USER},
     * decided by the admin at the time of the suspension, with the id auth-service gave it. Only
     * events with {@code origin = ADMIN_PANEL} count; this service's own {@code UserSuspended},
     * read back from the same topic, carries no origin and is ignored. Nothing is emitted: the
     * suspension already happened. Idempotent by the inbox and by the case id; an erased user gets
     * no case.
     */
    public void handleAccountSuspended(AccountSuspendedEvent event) {
        if (!event.fromAdminPanel()) {
            return;
        }
        if (event.caseId() == null || event.userId() == null || event.occurredAt() == null
                || isAllZero(event.caseId())) {
            log.warn("Admin-panel UserSuspended without a case id, user or time is ignored eventId={}",
                    event.eventId());
            return;
        }
        if (!claimEvent(event.eventId(), AccountSuspendedEvent.TYPE)) {
            return;
        }
        if (!ownerFence.admitWrite(event.userId())) {
            return;
        }
        lockTarget(ModerationTargetType.USER, event.userId());
        if (cases.findById(event.caseId()).isPresent()) {
            return;
        }
        ModerationCase recorded = cases.save(ModerationCase.recordAdminSuspension(event.caseId(), event.userId(),
                ADMIN_PANEL_SUSPENSION_REASON, event.occurredAt()));
        // An all-zero moderator id means auth-service did not say who decided: record no decider.
        if (event.moderatorId() != null && !isAllZero(event.moderatorId())) {
            decisions.save(ModerationDecision.record(recorded.id(), event.moderatorId(), ModerationAction.SUSPEND_USER,
                    null, event.occurredAt()));
        }
        violations.save(UserViolation.record(event.userId(), recorded.id(), recorded.reason(), recorded.severity(),
                ModerationAction.SUSPEND_USER, event.occurredAt()));
    }

    private static boolean isAllZero(UUID id) {
        return id.getMostSignificantBits() == 0 && id.getLeastSignificantBits() == 0;
    }

    /**
     * A published spot ended in parking-service while it lived (expired, reported filled, claimed, taken
     * back by its owner). Its case is not closed: a moderator's rejection still counts, and parking-service
     * confirms it without changing the spot. The end is recorded so staff see it on the case. The
     * first end of a spot is kept.
     *
     * <p>A spot whose owner took it back before it was published closes the way a refused one does
     * ({@link #handleParkingSpotRejectionApplied}): parking-service ignores any decision about it.
     */
    public void handleParkingSpotEnded(String eventType, ParkingSpotEndedEvent event) {
        String endReason = switch (eventType) {
            case SPOT_EXPIRED -> "EXPIRED";
            case SPOT_MARKED_FILLED -> "FILLED";
            case SPOT_CLAIMED -> "CLAIMED";
            default -> throw new IllegalArgumentException("Not a spot end: " + eventType);
        };
        if (!claimEvent(event.eventId(), eventType)) {
            return;
        }
        if (event.parkingSpotId() == null) {
            log.warn("A spot end without a spot id is ignored eventId={}", event.eventId());
            return;
        }
        String reason = event.reason() != null && !event.reason().isBlank()
                ? reviewFailureReason(event.reason()) : endReason;
        if (event.neverPublished()) {
            closeNeverPublishedSpot(event.parkingSpotId(), reason, event.occurredAt());
            return;
        }
        Instant now = clock.instant();
        spotEndings.record(event.parkingSpotId(), reason, event.occurredAt() != null ? event.occurredAt() : now, now);
    }

    /** A claim of the spot was undone inside its window: the spot lives again, so its claim is forgotten. */
    public void handleParkingSpotClaimUndone(ParkingSpotClaimUndoneEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotClaimUndone")) {
            return;
        }
        if (event.spotId() != null) {
            spotEndings.forgetClaim(event.spotId());
        }
    }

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
     * An AI result, on which parking-service decides about the spot. A case is opened only when
     * the signal is <em>meaningful</em>: a FAILED / not-a-parking-spot verdict,
     * or a WARNING carrying legal-placement risk. PASSED results — and WARNINGs that are
     * only image-quality concerns — open no case.
     *
     * <p>The refusal of a photo no spot uses opens no case: there is nothing to decide, and a spot that
     * uses the photo later gets a result of its own. The case a refusal opens on a spot closes again
     * when parking-service applies it ({@link #handleParkingSpotRejectionApplied}); it stays open when
     * the spot was published already, because then nothing else ends that spot.
     *
     * <p>One photo gets one case (#821). ai-validation reports a spot photo twice: for the upload,
     * with no spot id, and for the spot. A result that names both links the media to its spot,
     * and moves a case the upload's result already opened on the media to that spot. A result for
     * the media alone is about the linked spot when there is one. Only a media object no result
     * has linked to a spot (a standalone media validation) gets a case on the media.
     *
     * <p>The spot's lock is taken before anything is linked, moved or opened (#814), so a review
     * failure of the spot arriving on another listener thread never interleaves with this result.
     */
    public void handleAiValidationCompleted(AiValidationCompletedEvent event) {
        if (!claimEvent(event.eventId(), "AiValidationCompleted")) {
            return;
        }
        UUID spotId = spotOfValidatedMedia(event);
        if (spotId != null) {
            spotLock.lock(spotId);
            if (event.mediaId() != null && event.parkingSpotId() != null) {
                mediaSpots.link(event.mediaId(), spotId, clock.instant());
            }
            moveMediaCaseToSpot(event.mediaId(), spotId);
        }
        aiValidationCase(event).ifPresent(decision -> {
            if (spotId != null) {
                openCaseIfAbsent(ModerationTargetType.PARKING_SPOT, spotId,
                        null, decision.reason(), decision.severity());
            } else if (decision.reason() != ModerationReason.NOT_A_PARKING_SPOT) {
                openCaseIfAbsent(ModerationTargetType.MEDIA, event.mediaId(),
                        null, decision.reason(), decision.severity());
            }
        });
    }

    /**
     * The automatic photo check refused a spot that was still waiting for it: parking-service rejected
     * it for good and ignores any later decision about it. The spot closes the way a failed review does
     * ({@link #handleParkingSpotReviewFailed}): its open case and the open cases of its photos expire,
     * later decisions are refused and no new case opens, so the order in which this event and the AI
     * result arrive does not matter. Nobody decided, so nothing is recorded as a decision, the owner has
     * nothing to appeal, and no event is sent.
     *
     * <p>A moderator's rejection is ignored: it is a decision made here, and a case that a report fed stays open on purpose.
     */
    public void handleParkingSpotRejectionApplied(ParkingSpotRejectionAppliedEvent event) {
        if (!event.fromAi()) {
            return;
        }
        if (!claimEvent(event.eventId(), "ParkingSpotRejectionApplied")) {
            return;
        }
        UUID spotId = event.parkingSpotId();
        if (spotId == null) {
            log.warn("ParkingSpotRejectionApplied without a spot id is ignored eventId={}", event.eventId());
            return;
        }
        closeNeverPublishedSpot(spotId, AI_REJECTED, event.occurredAt());
    }

    /**
     * The spot's review ended in parking-service ({@code REVIEW_FAILED}, #814): it was still
     * pending at max-publishable-age, or its AI retries ran out. The spot is never published and
     * parking-service ignores any later decision about it, so its open case closes as
     * {@code EXPIRED} with parking-service's reason, and moderation refuses later decisions on the
     * spot and opens no new case for it.
     *
     * <p>Nobody decided, so nothing is recorded as a decision and no event is sent: the owner hears
     * about the failure from parking-service's own event. The photo's case still on the media moves
     * to the spot first (#821); if the spot already had a case of its own, the photo's case closes
     * on the media too. Idempotent: the inbox drops a redelivery, the first failure of a spot is
     * kept, and an expired case is not open any more.
     *
     * <p>The spot's lock is taken first, so an AI result, report or decision about the spot on
     * another thread either commits before this failure (whose expiry then sees its case) or sees
     * the failure.
     *
     * <p>Reason {@code OWNER_ERASED} comes only from parking-service's one-off re-emission for the
     * spots the erasure sentinel owns (#841): spots created before V20, whose cases the owner's
     * erasure could not find. Such a spot closes the way the erasure closes the owner's spots
     * ({@link SpotOwners#closeSpotOfErasedOwner}): its open cases and the cases of the photos linked
     * to it close at their own last change, and the spot is recorded as ended at the time parking
     * recorded its end (or a later case change), never the clock. The event carries no photo (the
     * erasure cleared it) and its owner field, the sentinel, is not read. One without
     * {@code occurredAt} is logged and dropped: it never takes the review-failure path, which uses
     * the clock.
     */
    public void handleParkingSpotReviewFailed(ParkingSpotReviewFailedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotReviewFailed")) {
            return;
        }
        UUID spotId = event.parkingSpotId();
        if (spotId == null) {
            log.warn("ParkingSpotReviewFailed without a spot id is ignored eventId={}", event.eventId());
            return;
        }
        if (SpotOwners.REASON_OWNER_ERASED.equals(event.reason())) {
            if (event.occurredAt() == null) {
                // parking-service always sends the spot's recorded end. Without it, the review-failure
                // path below would stamp this erased owner's spot with the clock: drop it instead.
                log.warn("ParkingSpotReviewFailed OWNER_ERASED without occurredAt is dropped eventId={} spotId={}",
                        event.eventId(), spotId);
                return;
            }
            // parking-service's one-off re-emission for an erased owner's spot (#841): close it exactly
            // as the owner's erasure would have, with the spot's recorded end and never the clock.
            SpotOwners.Closed closed = spotOwners.closeSpotOfErasedOwner(spotId, event.occurredAt());
            // Counts only, as the erasure logs.
            log.info("ParkingSpotReviewFailed OWNER_ERASED closed the spot's moderation spotCases={} photoCases={}",
                    closed.spotCases(), closed.photoCases());
            return;
        }
        spotLock.lock(spotId);
        Instant now = clock.instant();
        String reason = reviewFailureReason(event.reason());
        spotReviewFailures.record(spotId, reason, event.occurredAt() != null ? event.occurredAt() : now, now);
        if (event.mediaId() != null) {
            mediaSpots.link(event.mediaId(), spotId, now);
            // The failure is recorded, so the photo's case closes as it moves (or beside the spot's own case).
            moveMediaCaseToSpot(event.mediaId(), spotId);
        }
        expireActiveCase(ModerationTargetType.PARKING_SPOT, spotId, reason, now);
    }

    /**
     * The spots whose review failed in parking-service that still have an open case (#814), at
     * most {@code limit}, by spot id. {@code ParkingSpotReviewFailed} closes the case when it
     * arrives, including the failures parking-service re-emits once for spots that failed before
     * moderation-service consumed the event (spot moderation runbook); this finds any case a gap
     * still left open. {@link #expireOpenCaseOfFailedSpot} closes each.
     */
    @Transactional(readOnly = true)
    public List<UUID> findFailedSpotsWithAnOpenCase(int limit) {
        return spotReviewFailures.findFailedSpotsWithAnOpenCase(limit);
    }

    /**
     * Closes the open case of a spot whose review failed as {@code EXPIRED}, with the recorded
     * reason (#814), the way {@code ParkingSpotReviewFailed} does: without a decision or an event.
     * Runs under the spot's lock, so it does not interleave with a decision on the spot. Returns
     * whether a case closed: false when the spot's review did not fail or its case is closed already.
     */
    public boolean expireOpenCaseOfFailedSpot(UUID spotId) {
        spotLock.lock(spotId);
        return spotReviewFailures.findReason(spotId)
                .map(reason -> expireActiveCase(ModerationTargetType.PARKING_SPOT, spotId, reason, clock.instant()))
                .orElse(false);
    }

    // --- Internals ---

    /**
     * Ends the moderation of a spot that will never be published: records the end, which refuses later
     * decisions and new cases, and closes the open cases of the spot and of its photos.
     */
    private void closeNeverPublishedSpot(UUID spotId, String reason, Instant endedAt) {
        spotLock.lock(spotId);
        Instant now = clock.instant();
        spotReviewFailures.record(spotId, reason, endedAt != null ? endedAt : now, now);
        expireActiveCase(ModerationTargetType.PARKING_SPOT, spotId, reason, now);
        // The event names no photo: the links do. A photo linked later closes its case as it is linked.
        for (UUID mediaId : mediaSpots.findMediaOf(spotId)) {
            expireActiveCase(ModerationTargetType.MEDIA, mediaId, reason, now);
        }
    }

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

    /**
     * Refuses a moderator the case about their own account. A super admin is exempt, so a case
     * about the only staff account can still be closed; the decision records their id.
     */
    private static void refuseOwnAccountCase(ModerationCase moderationCase, UUID moderatorId,
                                             boolean callerIsSuperAdmin) {
        if (moderationCase.targetsUser(moderatorId) && !callerIsSuperAdmin) {
            throw new ModerationException(ModerationErrorCode.OWN_CASE_DECISION,
                    "A moderator cannot handle a case about their own account; another moderator decides.");
        }
    }

    /**
     * Refuses a decision on the moderator's own spot, or on a photo an AI result linked to it. Fails
     * closed: when parking-service cannot answer, the decision is refused with {@code PARKING_UNAVAILABLE}.
     */
    private void refuseOwnSpotDecision(ModerationCase moderationCase, UUID moderatorId) {
        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT
                && decidesOnOwnSpot(moderationCase, moderatorId)) {
            throw ownSpotDecision();
        }
        if (moderationCase.targetType() == ModerationTargetType.MEDIA) {
            Optional<UUID> spot = mediaSpots.findSpotOf(moderationCase.targetId());
            if (spot.isPresent() && spotSubmitters.isSubmittedBy(spot.get(), moderatorId)) {
                throw ownSpotDecision();
            }
        }
    }

    /**
     * Whether the case is about the moderator's own spot (or a photo of it). The owner comes from the
     * case, then from {@code spot_owners}, and only then from parking-service. When parking-service
     * cannot answer, {@code tolerateUnavailable} lets a take through (the decision checks again);
     * otherwise {@code PARKING_UNAVAILABLE} is thrown.
     */
    private boolean concernsOwnSpot(ModerationCase moderationCase, UUID moderatorId, boolean tolerateUnavailable) {
        UUID spotId;
        if (moderationCase.targetType() == ModerationTargetType.PARKING_SPOT) {
            if (moderationCase.ownerUserId() != null) {
                return moderationCase.ownerUserId().equals(moderatorId);
            }
            spotId = moderationCase.targetId();
        } else if (moderationCase.targetType() == ModerationTargetType.MEDIA) {
            spotId = mediaSpots.findSpotOf(moderationCase.targetId()).orElse(null);
            if (spotId == null) {
                return false;
            }
        } else {
            return false;
        }
        Optional<UUID> knownOwner = spotOwners.findOwner(spotId);
        if (knownOwner.isPresent()) {
            return knownOwner.get().equals(moderatorId);
        }
        try {
            return spotSubmitters.isSubmittedBy(spotId, moderatorId);
        } catch (ModerationException unavailable) {
            if (unavailable.errorCode() != ModerationErrorCode.PARKING_UNAVAILABLE || !tolerateUnavailable) {
                throw unavailable;
            }
            log.warn("Own-spot check skipped on assignment: parking-service unavailable caseId={}",
                    moderationCase.id());
            return false;
        }
    }

    private static ModerationException ownSpotDecision() {
        return new ModerationException(ModerationErrorCode.OWN_SPOT_DECISION,
                "A moderator cannot decide on a spot they submitted; another moderator decides.");
    }

    /** Whether the target is a spot whose review ended in parking-service (#814). */
    private boolean spotReviewEnded(ModerationTargetType targetType, UUID targetId) {
        return targetType == ModerationTargetType.PARKING_SPOT && spotReviewFailures.hasFailed(targetId);
    }

    /** Refuses a decision on a spot whose review ended in parking-service (#814). */
    private void refuseIfSpotReviewEnded(UUID spotId) {
        if (spotReviewFailures.hasFailed(spotId)) {
            throw new ModerationException(ModerationErrorCode.CASE_EXPIRED,
                    "This spot's review already ended in parking-service: the spot will not be published, "
                            + "so it takes no decision.");
        }
    }

    /**
     * Serializes the use cases that open or feed a case about the target: the spot's lock (#814) for
     * a spot, a lock on the target for an account or a photo. The account's lock also serializes the
     * decisions on its status with the accepted appeals that read them (D-A5).
     */
    private void lockTarget(ModerationTargetType targetType, UUID targetId) {
        if (targetType == ModerationTargetType.PARKING_SPOT) {
            spotLock.lock(targetId);
        } else {
            targetLock.lock(targetType, targetId);
        }
    }

    /** Closes the target's open case as EXPIRED, if it has one; returns whether it did. */
    private boolean expireActiveCase(ModerationTargetType targetType, UUID targetId, String reason, Instant now) {
        return cases.findActiveByTarget(targetType, targetId).map(openCase -> {
            openCase.expire(reason, now);
            cases.save(openCase);
            log.info("Moderation case expired: the spot's review ended caseId={} targetType={} targetId={} reason={}",
                    openCase.id(), targetType, targetId, reason);
            return true;
        }).orElse(false);
    }

    /** parking-service's reason, fitted to the stored column; a missing one is recorded as UNKNOWN. */
    private static String reviewFailureReason(String reason) {
        if (reason == null || reason.isBlank()) {
            return "UNKNOWN";
        }
        String trimmed = reason.strip();
        return trimmed.length() <= REVIEW_FAILURE_REASON_MAX_LENGTH
                ? trimmed : trimmed.substring(0, REVIEW_FAILURE_REASON_MAX_LENGTH);
    }

    /**
     * The spot the validated media belongs to: the result's own spot (linked to the media once the
     * spot is locked), or else the spot an earlier result linked it to. Null for standalone media.
     */
    private UUID spotOfValidatedMedia(AiValidationCompletedEvent event) {
        if (event.parkingSpotId() != null || event.mediaId() == null) {
            return event.parkingSpotId();
        }
        return mediaSpots.findSpotOf(event.mediaId()).orElse(null);
    }

    /**
     * Moves the open case on the media, if any, to the spot it belongs to (#821). When the spot
     * already has an open case of its own (opened by a report or a community verification, not by
     * this photo's AI result), both stay open and a warning names them: a moderator closes one.
     * When the spot's review already ended (#814), the photo's case closes as {@code EXPIRED}
     * instead, on the spot or beside the spot's own case: no case stays open on a spot that takes
     * no decision. Call it under the spot's lock.
     */
    private void moveMediaCaseToSpot(UUID mediaId, UUID spotId) {
        if (mediaId == null) {
            return;
        }
        cases.findActiveByTarget(ModerationTargetType.MEDIA, mediaId).ifPresent(mediaCase -> {
            Instant now = clock.instant();
            Optional<String> reviewFailure = spotReviewFailures.findReason(spotId);
            Optional<ModerationCase> spotCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spotId);
            if (spotCase.isEmpty()) {
                mediaCase.moveToSpot(spotId, now);
            } else if (reviewFailure.isEmpty()) {
                log.warn("Media case stays on the media: its spot already has an open case mediaCaseId={} "
                        + "spotCaseId={} spotId={}", mediaCase.id(), spotCase.get().id(), spotId);
                return;
            }
            reviewFailure.ifPresent(reason -> {
                mediaCase.expire(reason, now);
                log.info("Moderation case expired: the spot's review ended caseId={} targetType={} targetId={} "
                        + "spotId={} reason={}", mediaCase.id(), mediaCase.targetType(), mediaCase.targetId(),
                        spotId, reason);
            });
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
        lockTarget(targetType, targetId);
        if (spotReviewEnded(targetType, targetId)) {
            // #814: a late signal about a spot that will never be published opens no case.
            return;
        }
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
