package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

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
import com.parkio.moderation.domain.event.ModerationEvent;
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
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

/**
 * Behavioural unit tests for {@link ModerationApplicationService} using in-memory
 * fake ports — no Spring, no DB. Role enforcement is a presentation concern and is
 * covered separately in {@code ModerationControllerTest}.
 */
class ModerationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-08T12:00:00Z");

    private FakeCaseRepository cases;
    private FakeReportRepository reports;
    private FakeAppealRepository appeals;
    private FakeViolationRepository violations;
    private FakeDecisionRepository decisions;
    private FakeInbox inbox;
    private FakeOutbox outbox;
    private FakeSpotSubmitters spotSubmitters;
    private FakeSpotReviewFailures spotReviewFailures;
    private FakeSpotLocks spotLocks;
    private List<UUID> lockedTargets;
    /** The owner fence's admissions ("fence id") and the target locks ("lock id"), in the order they were taken. */
    private List<String> locksInOrder;
    private SpotOwners spotOwners;
    private FakeMediaSpotLinks mediaSpots;
    private FakeSpotEndings spotEndings;
    private Duration appealWindow;
    private boolean reversalEnabled;
    private ReportSettings reportSettings;
    private Instant now;
    private ModerationApplicationService service;
    private ReportIntake intake;
    private List<SpotSubmitterCheck.FailureKind> uncheckedReports;

    @BeforeEach
    void setUp() {
        cases = new FakeCaseRepository();
        reports = new FakeReportRepository();
        appeals = new FakeAppealRepository();
        violations = new FakeViolationRepository();
        decisions = new FakeDecisionRepository();
        inbox = new FakeInbox();
        outbox = new FakeOutbox();
        spotSubmitters = new FakeSpotSubmitters();
        spotReviewFailures = new FakeSpotReviewFailures(cases);
        spotLocks = new FakeSpotLocks();
        lockedTargets = new ArrayList<>();
        locksInOrder = new ArrayList<>();
        spotOwners = Mockito.mock(SpotOwners.class);
        mediaSpots = new FakeMediaSpotLinks();
        spotEndings = new FakeSpotEndings();
        appealWindow = AppealSettings.DEFAULT_WINDOW;
        reversalEnabled = true;
        reportSettings = ReportSettings.defaults();
        now = NOW;
        buildService();
        uncheckedReports = new ArrayList<>();
        intake = new ReportIntake(service, spotSubmitters, spotOwners, mediaSpots, uncheckedReports::add);
    }

    /** (Re)builds the service on the same fakes, with the current appeal settings and clock. */
    private void buildService() {
        Clock clock = new Clock() {
            @Override public java.time.ZoneId getZone() { return ZoneOffset.UTC; }
            @Override public Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public Instant instant() { return now; }
        };
        service = new ModerationApplicationService(cases, reports, appeals, violations, decisions,
                outbox, inbox, new ModerationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) {
                        locksInOrder.add("fence " + userId);
                        return !erasedUsers.contains(userId);
                    }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                    @Override public Set<UUID> erasedAmong(java.util.Collection<UUID> userIds) {
                        Set<UUID> erased = new HashSet<>(userIds);
                        erased.retainAll(erasedUsers);
                        return erased;
                    }
                }, spotSubmitters, mediaSpots, spotReviewFailures, spotLocks,
                (targetType, targetId) -> {
                    lockedTargets.add(targetId);
                    locksInOrder.add("lock " + targetId);
                }, spotOwners, spotEndings,
                new AppealSettings(appealWindow, reversalEnabled), reportSettings, clock);
    }

    /** Rebuilds the service with these report limits, and the intake on it. */
    private void useReportSettings(ReportSettings settings) {
        reportSettings = settings;
        buildService();
        intake = new ReportIntake(service, spotSubmitters, spotOwners, mediaSpots, uncheckedReports::add);
    }

    private final Set<UUID> erasedUsers = new HashSet<>();

    @Test
    void userCreatesNonSeriousReportWithoutOpeningCase() {
        UUID reporter = UUID.randomUUID();
        UUID spot = UUID.randomUUID();

        UserReport report = service.createReport(new CreateReportCommand(
                reporter, ModerationTargetType.PARKING_SPOT, spot, ModerationReason.OLD_PHOTO, "blurry"));

        assertThat(report.reporterUserId()).isEqualTo(reporter);
        assertThat(report.caseId()).isNull();
        assertThat(cases.byId).isEmpty();
    }

    // --- Report limits (owner decision D-P6) ---

    /** Files a report on a fresh spot at the given time; the clock is set back to NOW afterwards. */
    private UserReport reportAt(UUID reporter, Instant at) {
        now = at;
        try {
            return service.createReport(new CreateReportCommand(reporter, ModerationTargetType.PARKING_SPOT,
                    UUID.randomUUID(), ModerationReason.OLD_PHOTO, null));
        } finally {
            now = NOW;
        }
    }

    @Test
    void aUserFilesAtMostTheLimitInTheWindowAndTheNextReportSaysWhenToRetry() {
        useReportSettings(new ReportSettings(3, Duration.ofHours(24), Duration.ofHours(24)));
        UUID reporter = UUID.randomUUID();
        reportAt(reporter, NOW.minus(Duration.ofHours(25)));
        reportAt(reporter, NOW.minus(Duration.ofHours(23)));
        reportAt(reporter, NOW.minus(Duration.ofHours(2)));
        reportAt(reporter, NOW.minus(Duration.ofMinutes(1)));
        reportAt(UUID.randomUUID(), NOW.minus(Duration.ofMinutes(1)));

        assertThatThrownBy(() -> reportAt(reporter, NOW))
                .isInstanceOfSatisfying(ModerationRateLimitedException.class, limited -> {
                    assertThat(limited.errorCode()).isEqualTo(ModerationErrorCode.RATE_LIMITED);
                    // The report of 23 hours ago leaves the window in an hour; then there is room for one.
                    assertThat(limited.retryAfter()).isEqualTo(Duration.ofHours(1));
                });
        assertThat(reports.findByReporterUserId(reporter)).hasSize(4);
        // Under the reporter's lock, so two reports at once are counted one after the other.
        assertThat(reports.lockedReporters).contains(reporter);
    }

    @Test
    void reportsOlderThanTheWindowAndOtherUsersReportsLeaveRoom() {
        useReportSettings(new ReportSettings(2, Duration.ofHours(24), Duration.ofHours(24)));
        UUID reporter = UUID.randomUUID();
        reportAt(reporter, NOW.minus(Duration.ofHours(24)));
        reportAt(reporter, NOW.minus(Duration.ofHours(30)));
        reportAt(UUID.randomUUID(), NOW.minus(Duration.ofMinutes(5)));
        reportAt(UUID.randomUUID(), NOW.minus(Duration.ofMinutes(4)));

        reportAt(reporter, NOW);
        reportAt(reporter, NOW);

        assertThatThrownBy(() -> reportAt(reporter, NOW))
                .isInstanceOfSatisfying(ModerationRateLimitedException.class,
                        limited -> assertThat(limited.retryAfter()).isEqualTo(Duration.ofHours(24)));
    }

    @Test
    void theDefaultLimitIsThirtyReportsInTwentyFourHours() {
        UUID reporter = UUID.randomUUID();
        for (int i = 0; i < 30; i++) {
            reportAt(reporter, NOW.minus(Duration.ofMinutes(30 - i)));
        }

        assertThatThrownBy(() -> reportAt(reporter, NOW))
                .isInstanceOfSatisfying(ModerationRateLimitedException.class,
                        limited -> assertThat(limited.retryAfter())
                                .isEqualTo(Duration.ofHours(24).minus(Duration.ofMinutes(30))));
    }

    /** The intake refuses a user over the limit before it asks parking-service anything. */
    @Test
    void theIntakeRefusesAUserOverTheLimitBeforeAskingParking() {
        useReportSettings(new ReportSettings(1, Duration.ofHours(24), Duration.ofHours(24)));
        UUID reporter = UUID.randomUUID();
        reportAt(reporter, NOW.minus(Duration.ofHours(1)));
        UUID spot = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> intake.file(new CreateReportCommand(reporter, ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.FAKE_PHOTO, null)))
                .isInstanceOf(ModerationRateLimitedException.class);
        assertThat(spotSubmitters.askedAbout).isEmpty();
        assertThat(cases.byId).isEmpty();
    }

    /**
     * No other service is asked about a reported account or photo: a report naming an id nobody knows opens a
     * case that staff dismiss, and the report limit closes the flooding risk.
     */
    @Test
    void aReportOnAnUnknownAccountOrPhotoIsTakenWithoutAskingAnotherService() {
        UUID reporter = UUID.randomUUID();

        UserReport aboutAccount = intake.file(new CreateReportCommand(reporter, ModerationTargetType.USER,
                UUID.randomUUID(), ModerationReason.ABUSE_REPORT, null));
        UserReport aboutPhoto = intake.file(new CreateReportCommand(reporter, ModerationTargetType.MEDIA,
                UUID.randomUUID(), ModerationReason.FAKE_PHOTO, null));

        assertThat(aboutAccount.caseId()).isNotNull();
        assertThat(aboutPhoto.caseId()).isNotNull();
        assertThat(spotSubmitters.askedAbout).isEmpty();
    }

    @Test
    void aSpotThatEndedCanBeReportedInsideTheWindowAndIsRefusedAfterIt() {
        UUID reporter = UUID.randomUUID();
        UUID recent = UUID.randomUUID();
        UUID atTheLimit = UUID.randomUUID();
        UUID longAgo = UUID.randomUUID();
        spotEndings.record(recent, "EXPIRED", NOW.minus(Duration.ofHours(23)), NOW);
        spotEndings.record(atTheLimit, "CLAIMED", NOW.minus(Duration.ofHours(24)), NOW);
        spotEndings.record(longAgo, "FILLED", NOW.minus(Duration.ofDays(3)), NOW);

        UserReport accepted = service.createReport(new CreateReportCommand(reporter, ModerationTargetType.PARKING_SPOT,
                recent, ModerationReason.FAKE_PHOTO, null));

        assertThat(accepted.caseId()).isNotNull();
        for (UUID ended : List.of(atTheLimit, longAgo)) {
            assertThatThrownBy(() -> service.createReport(new CreateReportCommand(reporter,
                    ModerationTargetType.PARKING_SPOT, ended, ModerationReason.FAKE_PHOTO, null)))
                    .isInstanceOfSatisfying(ModerationException.class, refused -> assertThat(refused.errorCode())
                            .isEqualTo(ModerationErrorCode.SPOT_REPORT_WINDOW_CLOSED));
        }
        assertThat(reports.findByReporterUserId(reporter)).hasSize(1);
    }

    @Test
    void theEndedSpotWindowIsConfigurable() {
        useReportSettings(new ReportSettings(30, Duration.ofHours(24), Duration.ofHours(48)));
        UUID spot = UUID.randomUUID();
        spotEndings.record(spot, "EXPIRED", NOW.minus(Duration.ofHours(47)), NOW);

        assertThat(service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.PRIVATE_PROPERTY, null)).caseId()).isNotNull();
    }

    @Test
    void seriousReportOpensCaseImmediately() {
        UUID reporter = UUID.randomUUID();
        UUID spot = UUID.randomUUID();

        UserReport report = service.createReport(new CreateReportCommand(
                reporter, ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, "danger"));

        assertThat(report.caseId()).isNotNull();
        assertThat(cases.byId).hasSize(1);
        ModerationCase opened = cases.byId.get(report.caseId());
        assertThat(opened.status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(opened.reportCount()).isEqualTo(1);
        assertThat(outbox.events).hasExactlyElementsOfTypes(ModerationCaseOpenedEvent.class);
    }

    @Test
    void duplicateReportIsRejected() {
        UUID reporter = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        CreateReportCommand command = new CreateReportCommand(
                reporter, ModerationTargetType.PARKING_SPOT, spot, ModerationReason.WRONG_LOCATION, null);
        service.createReport(command);

        assertThatThrownBy(() -> service.createReport(command))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.DUPLICATE_REPORT);
    }


    /** F-31: duplicate appeal for the same resolved case is rejected. */
    @Test
    void f31DuplicateAppealIsRejected() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", true));
        service.createAppeal(targetUser, caseId, "please reconsider");
        assertThatThrownBy(() -> service.createAppeal(targetUser, caseId, "again"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.DUPLICATE_APPEAL);
    }

    /** F-31: admin-only sanctions refuse a non-admin caller. */
    @Test
    void f31NonAdminCannotSuspend() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
    }


    @Test
    void secondSeriousReportForSameTargetFeedsTheSameCase() {
        UUID spot = UUID.randomUUID();
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.ILLEGAL_OR_RISKY, null));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.ILLEGAL_OR_RISKY, null));

        assertThat(cases.byId).hasSize(1);
        assertThat(cases.byId.values().iterator().next().reportCount()).isEqualTo(2);
    }

    @Test
    void moderatorAssignsCase() {
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        UUID moderator = UUID.randomUUID();

        ModerationCase assigned = service.assignCase(caseId, moderator);

        assertThat(assigned.status()).isEqualTo(ModerationStatus.IN_REVIEW);
        assertThat(assigned.assignedModeratorId()).isEqualTo(moderator);
    }

    @Test
    void moderatorResolvesCaseRecordingDecisionAndEvents() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        UUID moderator = UUID.randomUUID();
        outbox.events.clear();

        ModerationCase resolved = service.resolveCase(
                new ResolveCaseCommand(caseId, moderator, ModerationAction.REJECT, "confirmed", false));

        assertThat(resolved.status()).isEqualTo(ModerationStatus.RESOLVED);
        assertThat(resolved.resolutionAction()).isEqualTo(ModerationAction.REJECT);
        assertThat(decisions.saved).hasSize(1);
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseResolvedEvent.class,
                com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent.class);
    }

    @Test
    void moderatorApprovalOfSpotCaseEmitsApprovalEventSoTheSpotCanBePublished() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        UUID moderator = UUID.randomUUID();
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, moderator, ModerationAction.APPROVE, "looks fine", false));

        // Approving is not merely "dismiss the case": the spot may be held in PENDING_REVIEW
        // waiting for exactly this signal, so an event must reach parking-service.
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseResolvedEvent.class,
                com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent.class);
        com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent emitted = outbox.events.stream()
                .filter(e -> e instanceof com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent)
                .map(e -> (com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent) e)
                .findFirst()
                .orElseThrow();
        assertThat(emitted.parkingSpotId()).isEqualTo(spot);
        assertThat(emitted.moderatorUserId()).isEqualTo(moderator);
        assertThat(emitted.moderationCaseId()).isEqualTo(caseId);
        // A decision on a case is not a queue decision: parking-service applies it as before.
        assertThat(emitted.fromReviewQueue()).isFalse();
    }

    // --- spot review queue (#808) -----------------------------------------------------------

    @Test
    void approvingASpotFromTheReviewQueueRecordsTheDecisionAndSendsTheApproval() {
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();

        ModerationCase decided = service.decideSpotReview(
                new DecideSpotReviewCommand(spot, moderator, ModerationAction.APPROVE, "clear photo"));

        assertThat(decided.id()).isEqualTo(ModerationCase.spotReviewCaseId(spot));
        assertThat(decided.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
        assertThat(decided.targetId()).isEqualTo(spot);
        assertThat(decided.reason()).isEqualTo(ModerationReason.AI_UNCERTAIN);
        assertThat(decided.reportCount()).isZero();
        // APPROVE dismisses the case: nothing wrong with the spot.
        assertThat(decided.status()).isEqualTo(ModerationStatus.REJECTED);
        assertThat(decided.resolutionAction()).isEqualTo(ModerationAction.APPROVE);
        assertThat(decided.resolutionNote()).isEqualTo("clear photo");
        assertThat(decided.resolvedAt()).isEqualTo(NOW);
        // The append-only audit record: who decided what, when, with which note.
        assertThat(decisions.saved).singleElement().satisfies(d -> {
            assertThat(d.caseId()).isEqualTo(decided.id());
            assertThat(d.moderatorId()).isEqualTo(moderator);
            assertThat(d.action()).isEqualTo(ModerationAction.APPROVE);
            assertThat(d.note()).isEqualTo("clear photo");
            assertThat(d.createdAt()).isEqualTo(NOW);
        });
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseOpenedEvent.class,
                ModerationCaseResolvedEvent.class,
                ParkingSpotApprovedByModeratorEvent.class);
        ParkingSpotApprovedByModeratorEvent approval = (ParkingSpotApprovedByModeratorEvent) outbox.events.get(2);
        assertThat(approval.parkingSpotId()).isEqualTo(spot);
        assertThat(approval.moderatorUserId()).isEqualTo(moderator);
        assertThat(approval.moderationCaseId()).isEqualTo(decided.id());
        assertThat(approval.reason()).isEqualTo("AI_UNCERTAIN");
        // parking-service applies a queue decision only to a spot still in PENDING_REVIEW.
        assertThat(approval.fromReviewQueue()).isTrue();
        // No case is left open behind the decision.
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot)).isEmpty();
    }

    @Test
    void rejectingASpotFromTheReviewQueueSendsTheRejectionWithoutAnOwnerPenalty() {
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();

        ModerationCase decided = service.decideSpotReview(
                new DecideSpotReviewCommand(spot, moderator, ModerationAction.REJECT, null));

        assertThat(decided.status()).isEqualTo(ModerationStatus.RESOLVED);
        assertThat(decided.resolutionAction()).isEqualTo(ModerationAction.REJECT);
        assertThat(decisions.saved).singleElement()
                .satisfies(d -> assertThat(d.action()).isEqualTo(ModerationAction.REJECT));
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseOpenedEvent.class,
                ModerationCaseResolvedEvent.class,
                ParkingSpotRejectedByModeratorEvent.class);
        ParkingSpotRejectedByModeratorEvent rejection = (ParkingSpotRejectedByModeratorEvent) outbox.events.get(2);
        assertThat(rejection.parkingSpotId()).isEqualTo(spot);
        assertThat(rejection.moderatorUserId()).isEqualTo(moderator);
        assertThat(rejection.ownerUserId()).isNull();
        assertThat(rejection.fromReviewQueue()).isTrue();
        assertThat(violations.saved).isEmpty();
    }

    @Test
    void aSpotWithAnOpenCaseNoReportFedIsDecidedThroughThatCase() {
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot));
        UUID openCaseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        outbox.events.clear();

        ModerationCase decided = service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, null));

        assertThat(decided.id()).isEqualTo(openCaseId);
        assertThat(cases.byId).hasSize(1);
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseResolvedEvent.class,
                ParkingSpotApprovedByModeratorEvent.class);
        // Made in the queue, so it is a queue decision even though it resolves another case.
        assertThat(((ParkingSpotApprovedByModeratorEvent) outbox.events.get(1)).fromReviewQueue()).isTrue();
    }

    @Test
    void aSpotIsDecidedOnlyOnce() {
        UUID spot = UUID.randomUUID();
        service.decideSpotReview(new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, null));
        outbox.events.clear();

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.REJECT, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        assertThat(decisions.saved).hasSize(1);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aSpotAlreadyDecidedThroughTheCaseListCannotBeDecidedAgainFromTheQueue() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));
        outbox.events.clear();

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aSpotReviewIsOnlyApprovedOrRejected() {
        assertThatThrownBy(() -> service.decideSpotReview(new DecideSpotReviewCommand(
                UUID.randomUUID(), UUID.randomUUID(), ModerationAction.SUSPEND_USER, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    // --- a moderator never decides on a spot they submitted (owner decision, #808) ---------

    @Test
    void aModeratorCannotApproveOrRejectTheirOwnSpotFromTheReviewQueue() {
        // Approving it would publish the spot, and ParkingSpotActivated earns its owner the upload
        // reward in gamification-service. The decision is refused before anything is recorded or
        // sent, so parking-service never hears of it and no reward can follow.
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        spotSubmitters.submitterBySpot.put(spot, moderator);

        for (ModerationAction action : List.of(ModerationAction.APPROVE, ModerationAction.REJECT)) {
            assertThatThrownBy(() -> service.decideSpotReview(
                    new DecideSpotReviewCommand(spot, moderator, action, "mine")))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
        }

        assertThat(cases.byId).isEmpty();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();

        // The spot still waits for another moderator, whose decision goes through.
        UUID otherModerator = UUID.randomUUID();
        service.decideSpotReview(new DecideSpotReviewCommand(spot, otherModerator, ModerationAction.APPROVE, null));

        assertThat(decisions.saved).singleElement()
                .satisfies(d -> assertThat(d.moderatorId()).isEqualTo(otherModerator));
        assertThat(outbox.events).filteredOn(ParkingSpotApprovedByModeratorEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((ParkingSpotApprovedByModeratorEvent) e).moderatorUserId())
                        .isEqualTo(otherModerator));
    }

    @Test
    void aModeratorCannotResolveACaseAboutTheirOwnSpot() {
        // The same rule on the case list. A case from a report or the AI names no owner, so
        // parking-service is asked; a case from a community rejection already names the owner.
        UUID moderator = UUID.randomUUID();
        UUID reportedSpot = UUID.randomUUID();
        UUID reportCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, reportedSpot);
        spotSubmitters.submitterBySpot.put(reportedSpot, moderator);
        UUID rejectedSpot = UUID.randomUUID();
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), rejectedSpot, moderator, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID rejectionCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, rejectedSpot)
                .orElseThrow().id();
        outbox.events.clear();
        spotSubmitters.askedAbout.clear();

        for (UUID caseId : List.of(reportCase, rejectionCase)) {
            // MARK_RISKY is retired (refused before anything else); REJECT is the spot's removal.
            for (ModerationAction action : List.of(ModerationAction.APPROVE, ModerationAction.REJECT)) {
                assertThatThrownBy(() -> service.resolveCase(
                        new ResolveCaseCommand(caseId, moderator, action, null, false)))
                        .isInstanceOf(ModerationException.class)
                        .extracting(e -> ((ModerationException) e).errorCode())
                        .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
            }
        }

        assertThat(cases.byId.get(reportCase).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(cases.byId.get(rejectionCase).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(spotSubmitters.askedAbout).containsOnly(reportedSpot);

        // Another moderator resolves the case as before.
        service.resolveCase(new ResolveCaseCommand(rejectionCase, UUID.randomUUID(), ModerationAction.REJECT,
                null, false));
        assertThat(cases.byId.get(rejectionCase).status()).isEqualTo(ModerationStatus.RESOLVED);
    }

    @Test
    void spotDecisionsAreRefusedWhenParkingServiceCannotSayWhoSubmittedTheSpot() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        outbox.events.clear();
        spotSubmitters.unavailable = true;

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(UUID.randomUUID(), UUID.randomUUID(), ModerationAction.APPROVE, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.PARKING_UNAVAILABLE);
        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.PARKING_UNAVAILABLE);

        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void casesAboutUsersAndMediaDoNotAskParkingService() {
        UUID userCase = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        UUID mediaCase = openSeriousCase(ModerationTargetType.MEDIA, UUID.randomUUID());
        spotSubmitters.unavailable = true;

        service.resolveCase(new ResolveCaseCommand(userCase, UUID.randomUUID(), ModerationAction.APPROVE, null, false));
        service.resolveCase(new ResolveCaseCommand(mediaCase, UUID.randomUUID(), ModerationAction.APPROVE, null, false));

        assertThat(spotSubmitters.askedAbout).isEmpty();
        assertThat(decisions.saved).hasSize(2);
    }

    @Test
    void theSpotReviewCaseIdIsStablePerSpot() {
        UUID spot = UUID.randomUUID();

        assertThat(ModerationCase.spotReviewCaseId(spot)).isEqualTo(ModerationCase.spotReviewCaseId(spot));
        assertThat(ModerationCase.spotReviewCaseId(spot)).isNotEqualTo(ModerationCase.spotReviewCaseId(UUID.randomUUID()));
    }

    @Test
    void usersCannotReportTheAiUncertainReason() {
        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), ModerationReason.AI_UNCERTAIN, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
    }

    @Test
    void moderatorApprovalOfNonSpotCaseEmitsNoSpotEvent() {
        UUID caseId = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(),
                ModerationAction.APPROVE, "no action", false));

        assertThat(outbox.events).hasExactlyElementsOfTypes(ModerationCaseResolvedEvent.class);
    }

    @Test
    void moderatorRejectionEventCarriesOwnerWhenCaseOpenedFromCommunityRejection() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        // A community rejection carries the owner — moderation records it on the case.
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), spot, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        ModerationCase opened = cases.byId.values().iterator().next();
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(opened.id(), UUID.randomUUID(),
                ModerationAction.REJECT, "confirmed", false));

        com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent emitted = outbox.events.stream()
                .filter(e -> e instanceof com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent)
                .map(e -> (com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent) e)
                .findFirst().orElseThrow();
        assertThat(emitted.ownerUserId()).isEqualTo(owner);
        assertThat(emitted.parkingSpotId()).isEqualTo(spot);
        assertThat(emitted.reason()).isEqualTo("ILLEGAL_OR_RISKY");
        assertThat(emitted.fromReviewQueue()).isFalse();
    }

    /**
     * D-P5: the rejected-spot number staff read counts, once per spot, the rejections sent here (or parking's
     * applied rejection, whichever comes first). Every staff rejection of a spot sends exactly one, naming the
     * spot, and its owner outside the review queue; a dismissal, an approval, an expired case, an account
     * decision and a refused second decision send none.
     */
    @Test
    void everyStaffRejectionOfASpotSendsExactlyOneRejectionAndNothingElseSendsAny() {
        UUID owner = UUID.randomUUID();
        UUID rejectedOnItsCase = UUID.randomUUID();
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(UUID.randomUUID(), rejectedOnItsCase, owner,
                UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID spotCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, rejectedOnItsCase).orElseThrow()
                .id();
        service.resolveCase(new ResolveCaseCommand(spotCase, UUID.randomUUID(), ModerationAction.REJECT, null,
                false));
        UUID rejectedInTheQueue = UUID.randomUUID();
        service.decideSpotReview(new DecideSpotReviewCommand(rejectedInTheQueue, UUID.randomUUID(),
                ModerationAction.REJECT, null));
        for (UUID decided : List.of(rejectedOnItsCase, rejectedInTheQueue)) {
            assertThatThrownBy(() -> service.decideSpotReview(new DecideSpotReviewCommand(decided,
                    UUID.randomUUID(), ModerationAction.REJECT, null)))
                    .isInstanceOf(ModerationException.class);
        }
        service.resolveCase(new ResolveCaseCommand(openSeriousCase(ModerationTargetType.PARKING_SPOT,
                UUID.randomUUID()), UUID.randomUUID(), ModerationAction.APPROVE, null, false));
        service.decideSpotReview(new DecideSpotReviewCommand(UUID.randomUUID(), UUID.randomUUID(),
                ModerationAction.APPROVE, null));
        UUID expired = UUID.randomUUID();
        openSeriousCase(ModerationTargetType.PARKING_SPOT, expired);
        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(), expired, null,
                "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW));
        service.resolveCase(new ResolveCaseCommand(openSeriousCase(ModerationTargetType.USER, owner),
                UUID.randomUUID(), ModerationAction.SUSPEND_USER, null, true));

        List<ParkingSpotRejectedByModeratorEvent> sent = outbox.events.stream()
                .filter(ParkingSpotRejectedByModeratorEvent.class::isInstance)
                .map(ParkingSpotRejectedByModeratorEvent.class::cast)
                .toList();
        assertThat(sent).extracting(ParkingSpotRejectedByModeratorEvent::parkingSpotId)
                .containsExactlyInAnyOrder(rejectedOnItsCase, rejectedInTheQueue);
        assertThat(sent).filteredOn(e -> e.parkingSpotId().equals(rejectedOnItsCase)).singleElement()
                .satisfies(e -> {
                    assertThat(e.ownerUserId()).isEqualTo(owner);
                    assertThat(e.fromReviewQueue()).isFalse();
                });
        assertThat(sent).filteredOn(e -> e.parkingSpotId().equals(rejectedInTheQueue)).singleElement()
                .satisfies(e -> assertThat(e.fromReviewQueue()).isTrue());
    }

    @Test
    void suspendingUserRecordsViolationAndEmitsSuspendedEvent() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "abuse",
                true));

        assertThat(violations.saved).hasSize(1);
        assertThat(violations.saved.get(0).userId()).isEqualTo(targetUser);
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseResolvedEvent.class, UserSuspendedEvent.class);
    }

    /** A suspension or restoration through a case names the case's reason, so auth-service can record why. */
    @Test
    void aSuspensionAndARestorationThroughACaseCarryTheCasesReason() {
        UUID targetUser = UUID.randomUUID();
        UUID suspendCase = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(suspendCase, UUID.randomUUID(), ModerationAction.SUSPEND_USER,
                null, true));
        UUID restoreCase = service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.USER,
                targetUser, ModerationReason.ILLEGAL_OR_RISKY, null)).caseId();
        // The suspension case is closed, so this report opened a new case about the account.
        assertThat(restoreCase).isNotEqualTo(suspendCase);
        service.resolveCase(new ResolveCaseCommand(restoreCase, UUID.randomUUID(), ModerationAction.RESTORE_USER,
                null, true));

        assertThat(outbox.events).filteredOn(UserSuspendedEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((UserSuspendedEvent) e).caseReason()).isEqualTo("ABUSE_REPORT"));
        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((UserRestoredEvent) e).caseReason()).isEqualTo("ILLEGAL_OR_RISKY"));
    }

    @Test
    void anAcceptedAppealRestoresTheAccountWithTheReversedCasesReason() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x",
                true));
        Appeal appeal = service.createAppeal(user, caseId, "sorry");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((UserRestoredEvent) e).caseReason()).isEqualTo("ABUSE_REPORT"));
    }

    /** Staff read who decided a case; a case nobody decided has no decider. */
    @Test
    void staffSeeWhoDecidedEachCase() {
        UUID moderator = UUID.randomUUID();
        UUID decided = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        UUID open = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        service.resolveCase(new ResolveCaseCommand(decided, moderator, ModerationAction.REDUCE_TRUST, null, true));

        Map<UUID, UUID> deciders = service.decidersOf(List.of(cases.byId.get(decided), cases.byId.get(open)));

        assertThat(deciders).containsExactly(Map.entry(decided, moderator));
    }

    /**
     * An approval that reached parking-service after the spot's publishable deadline did not publish the spot:
     * parking-service ended its review as STALE_BEFORE_PUBLICATION. The case says so.
     */
    @Test
    void anApprovalThatCameTooLateIsMarkedOnItsCase() {
        UUID lateSpot = UUID.randomUUID();
        UUID publishedSpot = UUID.randomUUID();
        UUID rejectedSpot = UUID.randomUUID();
        ModerationCase late = service.decideSpotReview(new DecideSpotReviewCommand(lateSpot, UUID.randomUUID(),
                ModerationAction.APPROVE, null));
        ModerationCase published = service.decideSpotReview(new DecideSpotReviewCommand(publishedSpot,
                UUID.randomUUID(), ModerationAction.APPROVE, null));
        ModerationCase rejected = service.decideSpotReview(new DecideSpotReviewCommand(rejectedSpot,
                UUID.randomUUID(), ModerationAction.REJECT, null));
        for (UUID spot : List.of(lateSpot, rejectedSpot)) {
            service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot, null,
                    "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW));
        }

        assertThat(service.lateApprovalsOf(List.of(late, published, rejected))).containsExactly(late.id());
    }

    /** Staff can pick one appeal status; the page stays bounded as without one. */
    @Test
    void staffListTheAppealsWithOneStatus() {
        UUID user = UUID.randomUUID();
        UUID decided = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(decided, UUID.randomUUID(), ModerationAction.DEDUCT_POINTS, null,
                true));
        Appeal open = service.createAppeal(user, decided, "please");

        assertThat(service.listAppeals(AppealStatus.OPEN, -3, 5000)).containsExactly(open);
        assertThat(appeals.lastByStatus)
                .containsExactly(AppealStatus.OPEN, 0, ModerationCaseRepository.STAFF_LIST_DEFAULT_SIZE);
        assertThat(service.listAppeals(AppealStatus.REJECTED, 2, 10)).isEmpty();
        assertThat(appeals.lastByStatus).containsExactly(AppealStatus.REJECTED, 2, 10);
        // Without a status, today's list: every appeal, OPEN first.
        assertThat(service.listAppeals(null, null, null)).containsExactly(open);
    }

    @Test
    void userAppealsOwnResolvedCase() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", true));
        outbox.events.clear();

        Appeal appeal = service.createAppeal(targetUser, caseId, "please reconsider");

        assertThat(appeal.appealUserId()).isEqualTo(targetUser);
        assertThat(appeals.byId).containsKey(appeal.id());
        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealCreatedEvent.class);
    }

    @Test
    void userCannotAppealUnrelatedCase() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", true));

        assertThatThrownBy(() -> service.createAppeal(UUID.randomUUID(), caseId, "not mine"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_FOUND);
    }

    /**
     * #667: the user can list the decisions about them — the RESOLVED cases that targeted
     * their account — each saying whether it can still be appealed. The list and
     * createAppeal agree: a listed appealable case can be appealed, then no longer is.
     */
    @Test
    void listsTheResolvedCasesAboutTheUserWithTheirAppealState() {
        UUID user = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        UUID appealedCase = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(appealedCase, admin, ModerationAction.DEDUCT_POINTS, "x", true));
        service.createAppeal(user, appealedCase, "please reconsider");
        UUID appealableCase = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(appealableCase, admin, ModerationAction.REDUCE_TRUST, "x", true));
        UUID dismissedCase = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(dismissedCase, admin, ModerationAction.APPROVE, "x", true));
        openSeriousCase(ModerationTargetType.USER, user); // still open: nothing was decided yet
        UUID otherUsersCase = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        service.resolveCase(new ResolveCaseCommand(otherUsersCase, admin, ModerationAction.REDUCE_TRUST, "x", true));
        UUID spotCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        service.resolveCase(new ResolveCaseCommand(spotCase, admin, ModerationAction.REJECT, "x", true));

        List<CaseAboutUser> aboutUser = service.getCasesAboutUser(user);

        assertThat(aboutUser).extracting(c -> c.moderationCase().id())
                .containsExactlyInAnyOrder(appealedCase, appealableCase);
        CaseAboutUser appealed = caseAbout(aboutUser, appealedCase);
        assertThat(appealed.appealable()).isFalse();
        assertThat(appealed.appeal().status()).isEqualTo(AppealStatus.OPEN);
        CaseAboutUser appealable = caseAbout(aboutUser, appealableCase);
        assertThat(appealable.appealable()).isTrue();
        assertThat(appealable.appeal()).isNull();

        service.createAppeal(user, appealableCase, "unfair");

        assertThat(caseAbout(service.getCasesAboutUser(user), appealableCase).appealable()).isFalse();
    }

    /** A decision in the user's favour (RESTORE_USER) is listed, but it cannot be appealed. */
    @Test
    void aRestoreDecisionIsListedButCannotBeAppealed() {
        UUID user = UUID.randomUUID();
        UUID restored = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(restored, UUID.randomUUID(), ModerationAction.RESTORE_USER, "x",
                true));

        assertThat(caseAbout(service.getCasesAboutUser(user), restored).appealable()).isFalse();
        assertThatThrownBy(() -> service.createAppeal(user, restored, "why"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_APPEALABLE);
        assertThat(appeals.byId).isEmpty();
    }

    /**
     * The resolution event says whether its target can appeal the decision, with the same rule
     * as the list and createAppeal, so notification-service does not re-derive it.
     */
    @Test
    void resolutionEventSaysWhetherTheTargetCanAppeal() {
        assertThat(appealableInEvent(ModerationTargetType.USER, ModerationAction.REDUCE_TRUST)).isTrue();
        assertThat(appealableInEvent(ModerationTargetType.USER, ModerationAction.SUSPEND_USER)).isTrue();
        assertThat(appealableInEvent(ModerationTargetType.USER, ModerationAction.RESTORE_USER)).isFalse();
        assertThat(appealableInEvent(ModerationTargetType.USER, ModerationAction.APPROVE)).isFalse();
        assertThat(appealableInEvent(ModerationTargetType.PARKING_SPOT, ModerationAction.REJECT)).isFalse();
    }

    private boolean appealableInEvent(ModerationTargetType targetType, ModerationAction action) {
        UUID caseId = openSeriousCase(targetType, UUID.randomUUID());
        outbox.events.clear();
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), action, "x", true));
        return outbox.events.stream()
                .filter(ModerationCaseResolvedEvent.class::isInstance)
                .map(ModerationCaseResolvedEvent.class::cast)
                .findFirst().orElseThrow()
                .appealable();
    }

    @Test
    void cannotAppealCaseThatIsNotResolved() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);

        assertThatThrownBy(() -> service.createAppeal(targetUser, caseId, "early"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_RESOLVED);
    }

    @Test
    void moderatorResolvesAppealAndAcceptingSuspensionRestoresUser() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", true));
        Appeal appeal = service.createAppeal(targetUser, caseId, "please reconsider");
        outbox.events.clear();

        Appeal resolved = service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "fair point", true);

        assertThat(resolved.isAccepted()).isTrue();
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                AppealResolvedEvent.class, ModerationDecisionReversedEvent.class, UserRestoredEvent.class);
    }

    @Test
    void eventHandlerIsIdempotent() {
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectedEvent event = new ParkingSpotRejectedEvent(
                UUID.randomUUID(), spot, UUID.randomUUID(), UUID.randomUUID(), "REJECTED", NOW);

        service.handleParkingSpotRejected(event);
        service.handleParkingSpotRejected(event); // redelivery

        assertThat(cases.byId).hasSize(1);
    }

    @Test
    void illegalRiskVerificationOpensCaseButAvailableVerificationDoesNot() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();

        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), spot, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), "AVAILABLE", NOW));

        assertThat(cases.byId.values()).singleElement().satisfies(opened -> {
            assertThat(opened.targetId()).isEqualTo(spot);
            assertThat(opened.ownerUserId()).isEqualTo(owner);
            assertThat(opened.reason()).isEqualTo(ModerationReason.ILLEGAL_OR_RISKY);
        });
    }

    // --- AI validation (advisory) handling ---

    @Test
    void passedAiValidationOpensNoCase() {
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "PASSED", 80, 5, 90, 88, List.of(), NOW));

        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void failedNotAParkingSpotWithSpotOpensHighParkingCase() {
        UUID spot = UUID.randomUUID();

        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), spot,
                "FAILED", 0, 10, 20, 40, List.of("NOT_A_PARKING_SPOT"), NOW));

        assertThat(cases.byId).hasSize(1);
        ModerationCase opened = cases.byId.values().iterator().next();
        assertThat(opened.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
        assertThat(opened.targetId()).isEqualTo(spot);
        assertThat(opened.reason()).isEqualTo(ModerationReason.NOT_A_PARKING_SPOT);
        assertThat(opened.severity()).isEqualTo(ModerationSeverity.HIGH);
        assertThat(outbox.events).hasExactlyElementsOfTypes(ModerationCaseOpenedEvent.class);
    }

    @Test
    void aRefusedPhotoNoSpotUsesOpensNoCase() {
        service.handleAiValidationCompleted(notAParkingSpot(UUID.randomUUID(), null));
        // Refused for its quality alone, without a risk type.
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), null, "FAILED", 0, 10, 20, 40, List.of(), NOW));

        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void warningWithLegalRiskOpensRiskCase() {
        UUID spot = UUID.randomUUID();

        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), spot,
                "WARNING", 70, 55, 80, 70, List.of("FIRE_HYDRANT"), NOW));

        assertThat(cases.byId).hasSize(1);
        ModerationCase opened = cases.byId.values().iterator().next();
        assertThat(opened.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
        assertThat(opened.reason()).isEqualTo(ModerationReason.ILLEGAL_OR_RISKY);
        assertThat(opened.severity()).isEqualTo(ModerationSeverity.MEDIUM);
    }

    @Test
    void warningWithoutLegalRiskOpensNoCase() {
        // A pure image-quality warning is advisory only — no legal/placement risk.
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "WARNING", 60, 10, 35, 60, List.of("LOW_IMAGE_QUALITY"), NOW));

        assertThat(cases.byId).isEmpty();
    }

    @Test
    void duplicateAiValidationEventIsSkippedViaInbox() {
        AiValidationCompletedEvent event = new AiValidationCompletedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "FAILED", 0, 10, 20, 40, List.of("NOT_A_PARKING_SPOT"), NOW);

        service.handleAiValidationCompleted(event);
        service.handleAiValidationCompleted(event); // redelivery

        assertThat(cases.byId).hasSize(1);
    }

    // --- #821: ai-validation reports a spot photo twice (upload without a spot, then the spot) ---

    @Test
    void anAiRejectedSpotPhotoOpensOneCaseOnTheSpotWhenTheUploadResultComesFirst() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();

        service.handleAiValidationCompleted(notAParkingSpot(media, null));
        service.handleAiValidationCompleted(notAParkingSpot(media, spot));

        assertThat(cases.byId.values()).singleElement().satisfies(opened -> {
            assertThat(opened.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(opened.targetId()).isEqualTo(spot);
            assertThat(opened.status()).isEqualTo(ModerationStatus.OPEN);
            assertThat(opened.reason()).isEqualTo(ModerationReason.NOT_A_PARKING_SPOT);
            assertThat(opened.severity()).isEqualTo(ModerationSeverity.HIGH);
            assertThat(opened.reportCount()).isEqualTo(1);
        });
        assertThat(outbox.events).hasExactlyElementsOfTypes(ModerationCaseOpenedEvent.class);
    }

    @Test
    void anAiRejectedSpotPhotoOpensOneCaseOnTheSpotWhenTheSpotResultComesFirst() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();

        service.handleAiValidationCompleted(notAParkingSpot(media, spot));
        service.handleAiValidationCompleted(notAParkingSpot(media, null));

        assertThat(cases.byId.values()).singleElement().satisfies(opened -> {
            assertThat(opened.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(opened.targetId()).isEqualTo(spot);
            assertThat(opened.reportCount()).isEqualTo(1);
        });
        assertThat(outbox.events).hasExactlyElementsOfTypes(ModerationCaseOpenedEvent.class);
    }

    /** A moderator already working the upload's case keeps it when it moves to the spot. */
    @Test
    void anUploadCaseAlreadyInReviewMovesToTheSpotWithItsModerator() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, null));
        UUID caseId = cases.byId.keySet().iterator().next();
        service.assignCase(caseId, moderator);

        service.handleAiValidationCompleted(notAParkingSpot(media, spot));

        assertThat(cases.byId.values()).singleElement().satisfies(moved -> {
            assertThat(moved.id()).isEqualTo(caseId);
            assertThat(moved.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(moved.targetId()).isEqualTo(spot);
            assertThat(moved.status()).isEqualTo(ModerationStatus.IN_REVIEW);
            assertThat(moved.assignedModeratorId()).isEqualTo(moderator);
        });
    }

    /**
     * A later result for the media alone (for example a revalidation after the provider failed)
     * is about the spot the media belongs to, even when the spot's own result opened no case.
     */
    @Test
    void aLaterResultForTheMediaAloneOpensItsCaseOnTheSpot() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();

        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), media, spot, "PASSED", 80, 5, 90, 88, List.of(), NOW));
        service.handleAiValidationCompleted(notAParkingSpot(media, null));

        assertThat(cases.byId.values()).singleElement().satisfies(opened -> {
            assertThat(opened.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(opened.targetId()).isEqualTo(spot);
        });
    }

    /** A media object that no spot result ever named is standalone: its case stays on the media. */
    @Test
    void aStandaloneMediaValidationStillOpensAMediaCase() {
        UUID standalone = UUID.randomUUID();
        service.handleAiValidationCompleted(notAParkingSpot(UUID.randomUUID(), UUID.randomUUID()));

        service.handleAiValidationCompleted(legalRiskWarning(standalone, null));

        assertThat(cases.byId.values())
                .filteredOn(c -> c.targetType() == ModerationTargetType.MEDIA)
                .singleElement()
                .satisfies(opened -> assertThat(opened.targetId()).isEqualTo(standalone));
    }

    private static AiValidationCompletedEvent notAParkingSpot(UUID media, UUID spot) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "FAILED", 0, 10, 20, 97, List.of("NOT_A_PARKING_SPOT"), NOW);
    }

    // --- The automatic refusal of a spot ends its moderation (ParkingSpotRejectionApplied from the AI) ---

    /**
     * The refusal and its application travel on two topics, so either may arrive first. Whatever the
     * order, no case waits for a decision that parking-service would ignore.
     */
    @Test
    void aSpotTheAutomaticCheckRefusedKeepsNoOpenCaseWhateverArrivesFirst() {
        UUID resultFirst = UUID.randomUUID();
        UUID rejectionFirst = UUID.randomUUID();

        service.handleAiValidationCompleted(notAParkingSpot(UUID.randomUUID(), resultFirst));
        outbox.events.clear();
        service.handleParkingSpotRejectionApplied(rejectionApplied(resultFirst, "AI"));

        assertThat(cases.byId.values()).singleElement().satisfies(expired -> {
            assertThat(expired.targetId()).isEqualTo(resultFirst);
            assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
            assertThat(expired.expiryReason()).isEqualTo("AI_REJECTED");
            assertThat(expired.resolvedAt()).isEqualTo(NOW);
            assertThat(expired.resolutionAction()).isNull();
            assertThat(expired.ownerUserId()).isNull();
        });
        cases.byId.clear();

        service.handleParkingSpotRejectionApplied(rejectionApplied(rejectionFirst, "AI"));
        service.handleAiValidationCompleted(notAParkingSpot(UUID.randomUUID(), rejectionFirst));

        assertThat(cases.byId).isEmpty();
        // Nobody decided: no audit record, nothing against the owner, nothing sent.
        assertThat(decisions.saved).isEmpty();
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /** No rejection follows for a spot that was published before the refusal: staff can still take it down. */
    @Test
    void theRefusalOfAPublishedSpotKeepsItsCaseOpenForStaff() {
        UUID media = UUID.randomUUID();
        UUID published = UUID.randomUUID();
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(
                UUID.randomUUID(), media, published, "PASSED", 80, 5, 90, 88, List.of(), NOW));
        service.handleAiValidationCompleted(notAParkingSpot(media, published));
        // Another spot's refusal is applied meanwhile.
        service.handleParkingSpotRejectionApplied(rejectionApplied(UUID.randomUUID(), "AI"));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, published).orElseThrow().id();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.RESOLVED);
    }

    /** The photo's case beside the spot's own case (#821) closes too; another spot's photo keeps its case. */
    @Test
    void thePhotoCaseOfARefusedSpotClosesWithTheSpot() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID otherMedia = UUID.randomUUID();
        mediaSpots.link(media, spot, NOW);
        mediaSpots.link(otherMedia, UUID.randomUUID(), NOW);
        UUID photoCase = openSeriousCase(ModerationTargetType.MEDIA, media);
        UUID otherPhotoCase = openSeriousCase(ModerationTargetType.MEDIA, otherMedia);
        UUID spotCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);

        service.handleParkingSpotRejectionApplied(rejectionApplied(spot, "AI"));

        for (UUID closed : List.of(photoCase, spotCase)) {
            assertThat(cases.byId.get(closed).status()).isEqualTo(ModerationStatus.EXPIRED);
            assertThat(cases.byId.get(closed).expiryReason()).isEqualTo("AI_REJECTED");
        }
        assertThat(cases.byId.get(otherPhotoCase).status()).isEqualTo(ModerationStatus.OPEN);
    }

    /**
     * A moderator's rejection comes back from parking-service with the same type. It must not end the
     * spot's moderation: a case that a report fed stays open for staff. Only the AI's rejection does.
     */
    @Test
    void aModeratorsAppliedRejectionChangesNothingHere() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);

        service.handleParkingSpotRejectionApplied(rejectionApplied(spot, "MODERATOR"));
        service.handleParkingSpotRejectionApplied(rejectionApplied(spot, null));

        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(spotReviewFailures.hasFailed(spot)).isFalse();
    }

    @Test
    void aDecisionOnASpotTheAutomaticCheckRefusedIsRefused() {
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectionApplied(rejectionApplied(spot, "AI"));

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
    }

    /** A redelivery is dropped by the inbox, and a rejection without a spot id is ignored. */
    @Test
    void anAppliedRefusalIsHandledOnceAndNeedsASpot() {
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent applied = rejectionApplied(spot, "AI");
        service.handleParkingSpotRejectionApplied(applied);
        assertThat(spotLocks.locked).containsOnly(spot);
        spotLocks.locked.clear();

        service.handleParkingSpotRejectionApplied(applied);
        service.handleParkingSpotRejectionApplied(rejectionApplied(null, "AI"));

        assertThat(spotLocks.locked).isEmpty();
        assertThat(spotReviewFailures.findReason(spot)).contains("AI_REJECTED");
    }

    private static ParkingSpotRejectionAppliedEvent rejectionApplied(UUID spot, String source) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot, source, NOW);
    }

    // --- The owner withdraws a spot that still waits for its review (ParkingSpotExpired) ---

    /**
     * Such a spot is never published and parking-service ignores a decision about it. The photo check's
     * result travels on another topic, so either may arrive first.
     */
    @Test
    void aSpotWithdrawnBeforeItWasPublishedKeepsNoOpenCaseWhateverArrivesFirst() {
        for (String waiting : List.of("PENDING_VALIDATION", "PENDING_REVIEW")) {
            UUID media = UUID.randomUUID();
            UUID resultFirst = UUID.randomUUID();
            UUID spotCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, resultFirst);
            UUID photoCase = openSeriousCase(ModerationTargetType.MEDIA, media);
            service.handleAiValidationCompleted(notAParkingSpot(media, resultFirst));
            outbox.events.clear();
            spotLocks.locked.clear();

            service.handleParkingSpotEnded("ParkingSpotExpired", withdrawal(resultFirst, waiting));

            assertThat(spotLocks.locked).containsOnly(resultFirst);
            for (UUID closed : List.of(spotCase, photoCase)) {
                assertThat(cases.byId.get(closed).status()).isEqualTo(ModerationStatus.EXPIRED);
                assertThat(cases.byId.get(closed).expiryReason()).isEqualTo("WITHDRAWN_BY_OWNER");
                assertThat(cases.byId.get(closed).resolutionAction()).isNull();
            }
            cases.byId.clear();

            UUID withdrawalFirst = UUID.randomUUID();
            service.handleParkingSpotEnded("ParkingSpotExpired", withdrawal(withdrawalFirst, waiting));
            service.handleAiValidationCompleted(notAParkingSpot(UUID.randomUUID(), withdrawalFirst));

            assertThat(cases.byId).isEmpty();
            assertThatThrownBy(() -> service.decideSpotReview(new DecideSpotReviewCommand(
                    withdrawalFirst, UUID.randomUUID(), ModerationAction.APPROVE, null)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        }
        // Nobody decided: no audit record, nothing against the owner, nothing sent.
        assertThat(decisions.saved).isEmpty();
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /** Drivers saw a published spot: its case waits for staff, and a rejection still names the owner. */
    @Test
    void aPublishedSpotThatItsOwnerWithdrewKeepsItsCaseOpen() {
        // An older parking-service does not say what the spot was before.
        for (String before : Arrays.asList("ACTIVE", "VERIFIED", "SUSPICIOUS", null)) {
            UUID spot = UUID.randomUUID();
            UUID owner = UUID.randomUUID();
            Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
            UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);

            service.handleParkingSpotEnded("ParkingSpotExpired", withdrawal(spot, before));

            assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
            assertThat(spotEndings.bySpot.get(spot).reason()).isEqualTo("WITHDRAWN_BY_OWNER");
            service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));
            assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);
        }
    }

    private static ParkingSpotEndedEvent withdrawal(UUID spot, String previousStatus) {
        return new ParkingSpotEndedEvent(UUID.randomUUID(), spot, previousStatus, "WITHDRAWN_BY_OWNER", NOW);
    }

    // --- #814: parking-service ends a spot's review (ParkingSpotReviewFailed) -----------------

    /**
     * A spot held in PENDING_REVIEW with a legal-risk case reaches max-publishable-age before a
     * moderator decides: parking-service fails it, and its case closes as EXPIRED.
     */
    @Test
    void aSpotWhoseReviewEndedClosesItsOpenCaseAsExpired() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, spot));
        UUID caseId = cases.byId.keySet().iterator().next();
        service.assignCase(caseId, UUID.randomUUID());
        UUID otherSpotCaseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        outbox.events.clear();

        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));

        ModerationCase expired = cases.byId.get(caseId);
        assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(expired.status().isTerminal()).isTrue();
        assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        assertThat(expired.resolvedAt()).isEqualTo(NOW);
        // Closed without a decision: no action, no audit record, nothing sent to any service.
        assertThat(expired.resolutionAction()).isNull();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot)).isEmpty();
        assertThat(cases.byId.get(otherSpotCaseId).status()).isEqualTo(ModerationStatus.OPEN);
    }

    @Test
    void aLateApprovalOfAnExpiredCaseIsRefused() {
        UUID caseId = expiredSpotCase(UUID.randomUUID());

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.APPROVE, "looks fine", false)))
                .isInstanceOf(ModerationException.class)
                .hasMessageContaining("STALE_BEFORE_PUBLICATION")
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /** Owner decision (#814): a late reject is refused too; abuse in the photo goes to a USER case. */
    @Test
    void aLateRejectionOfAnExpiredCaseIsRefused() {
        UUID caseId = expiredSpotCase(UUID.randomUUID());

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.REJECT, "no parking here", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(violations.saved).isEmpty();
    }

    @Test
    void anExpiredCaseCannotBeAssigned() {
        UUID caseId = expiredSpotCase(UUID.randomUUID());

        assertThatThrownBy(() -> service.assignCase(caseId, UUID.randomUUID()))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
    }

    /** A spot waiting in the review queue without a case: its queue decision is refused too. */
    @Test
    void aQueueDecisionOnASpotWhoseReviewEndedIsRefused() {
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotReviewFailed(reviewFailed(spot, UUID.randomUUID()));

        for (ModerationAction decision : List.of(ModerationAction.APPROVE, ModerationAction.REJECT)) {
            assertThatThrownBy(() -> service.decideSpotReview(
                    new DecideSpotReviewCommand(spot, UUID.randomUUID(), decision, null)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        }
        assertThat(cases.byId).isEmpty();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        // Refused before parking-service is asked who submitted the spot.
        assertThat(spotSubmitters.askedAbout).isEmpty();
    }

    @Test
    void aRedeliveredOrRepeatedReviewFailureChangesNothing() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, spot));
        ParkingSpotReviewFailedEvent failure = reviewFailed(spot, media);
        service.handleParkingSpotReviewFailed(failure);
        outbox.events.clear();

        service.handleParkingSpotReviewFailed(failure); // redelivery
        service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot, media,
                "PENDING_REVIEW", "MODERATION_RETRIES_EXHAUSTED", NOW)); // another event about the spot

        assertThat(cases.byId.values()).singleElement().satisfies(expired -> {
            assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
            assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        });
        assertThat(outbox.events).isEmpty();
    }

    // --- #841: parking-service's one-off OWNER_ERASED re-emission for the erasure sentinel's spots ---

    /**
     * A spot whose owner was erased before moderation-service kept spot owners (V20): its case an AI
     * result opened carries no owner id, so the owner's erasure could not find it. parking-service
     * re-emits the spot's end as {@code OWNER_ERASED}; moderation-service closes the spot the way the
     * owner's erasure closes it ({@link SpotOwners}: lock, record, close the spot's and its linked
     * photos' cases at their own times), with the spot's recorded end and never the clock, instead of
     * the review-failure path, which stamps the case with the clock.
     */
    @Test
    void anOwnerErasedReviewFailureClosesTheSpotTheWayTheOwnersErasureDoes() {
        UUID spot = UUID.randomUUID();
        Instant ended = Instant.parse("2026-11-22T09:30:00.000001Z");
        Mockito.when(spotOwners.closeSpotOfErasedOwner(spot, ended)).thenReturn(new SpotOwners.Closed(1, 1, 0));

        service.handleParkingSpotReviewFailed(ownerErased(UUID.randomUUID(), spot, ended));

        Mockito.verify(spotOwners).closeSpotOfErasedOwner(spot, ended);
        // Nothing here stamps the spot with the clock: no lock row or failure at NOW from this path.
        assertThat(spotLocks.locked).isEmpty();
        assertThat(spotReviewFailures.hasFailed(spot)).isFalse();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /** The inbox drops a redelivery; another event about the spot closes nothing new (SpotOwners is idempotent). */
    @Test
    void aRedeliveredOwnerErasedReviewFailureIsDroppedByTheInbox() {
        UUID spot = UUID.randomUUID();
        Instant ended = Instant.parse("2026-11-22T09:30:00.000001Z");
        ParkingSpotReviewFailedEvent event = ownerErased(UUID.randomUUID(), spot, ended);
        Mockito.when(spotOwners.closeSpotOfErasedOwner(spot, ended)).thenReturn(new SpotOwners.Closed(1, 1, 0));

        service.handleParkingSpotReviewFailed(event);
        service.handleParkingSpotReviewFailed(event);

        Mockito.verify(spotOwners, Mockito.times(1)).closeSpotOfErasedOwner(spot, ended);
    }

    /** Any other reason still takes the #814 path; SpotOwners is only for the erased owner's spots. */
    @Test
    void anotherReviewFailureReasonDoesNotTakeTheErasedOwnersPath() {
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotReviewFailed(reviewFailed(spot, null));

        Mockito.verifyNoInteractions(spotOwners);
        assertThat(spotReviewFailures.findReason(spot)).contains("STALE_BEFORE_PUBLICATION");
    }

    /**
     * parking-service always sends the spot's recorded end. An {@code OWNER_ERASED} event without it
     * is logged and dropped: it must not take the #814 path, which would stamp the spot's failure and
     * its case's closing with the clock (the time this erasure-related event is handled).
     */
    @Test
    void anOwnerErasedReviewFailureWithoutItsEndIsDroppedInsteadOfStampedWithTheClock() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        outbox.events.clear();
        spotLocks.locked.clear(); // opening the case locked the spot
        Mockito.clearInvocations(spotOwners); // filing the report asked whether the reporter owns the spot

        service.handleParkingSpotReviewFailed(ownerErased(UUID.randomUUID(), spot, null));

        Mockito.verifyNoInteractions(spotOwners);
        assertThat(spotLocks.locked).isEmpty();
        assertThat(spotReviewFailures.hasFailed(spot)).isFalse();
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(cases.byId.get(caseId).resolvedAt()).isNull();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    private static ParkingSpotReviewFailedEvent ownerErased(UUID eventId, UUID spot, Instant endedAt) {
        return new ParkingSpotReviewFailedEvent(eventId, spot, null, "PENDING_REVIEW", "OWNER_ERASED", endedAt);
    }

    /** The upload's case is still on the media when the spot fails: it moves to the spot and expires. */
    @Test
    void theUploadCaseOfASpotWhoseReviewEndedExpiresOnTheSpot() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, null));

        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));

        assertThat(cases.byId.values()).singleElement().satisfies(expired -> {
            assertThat(expired.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(expired.targetId()).isEqualTo(spot);
            assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        });
    }

    /** An AI result that arrives after the failure opens no case a moderator could never decide. */
    @Test
    void aLateAiResultOpensNoCaseOnASpotWhoseReviewEnded() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));

        service.handleAiValidationCompleted(legalRiskWarning(media, null));
        service.handleAiValidationCompleted(legalRiskWarning(media, spot));

        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aReportAboutASpotWhoseReviewEndedIsRecordedWithoutOpeningACase() {
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotReviewFailed(reviewFailed(spot, null));

        UserReport report = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, "danger"));

        assertThat(report.caseId()).isNull();
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /**
     * A media-service rejection opens a case on the photo after the spot failed (it never named
     * the spot). The next result naming both moves the case to the spot, where it closes with the
     * spot's reason instead of staying open on a spot that takes no decision.
     */
    @Test
    void aPhotoCaseMovedOntoASpotWhoseReviewEndedExpiresThere() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotReviewFailed(reviewFailed(spot, null));
        service.handleMediaRejected(new MediaRejectedEvent(UUID.randomUUID(), media, null,
                "PARKING_RELEVANCE", "not a parking spot", null, NOW));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.MEDIA, media).orElseThrow().id();
        spotLocks.locked.clear();

        service.handleAiValidationCompleted(legalRiskWarning(media, spot));

        assertThat(cases.byId.values()).singleElement().satisfies(expired -> {
            assertThat(expired.id()).isEqualTo(caseId);
            assertThat(expired.targetType()).isEqualTo(ModerationTargetType.PARKING_SPOT);
            assertThat(expired.targetId()).isEqualTo(spot);
            assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
            assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        });
        assertThat(spotLocks.locked).contains(spot);
    }

    /**
     * Every use case that opens, moves, decides or expires a spot's case takes the spot's lock, so
     * none interleaves with the spot's review failure (the race itself: SpotReviewFailurePostgresIT).
     */
    @Test
    void theUseCasesThatTouchASpotsCaseLockTheSpot() {
        UUID aiSpot = UUID.randomUUID();
        UUID failedSpot = UUID.randomUUID();
        UUID reportedSpot = UUID.randomUUID();
        UUID verifiedSpot = UUID.randomUUID();
        UUID rejectedSpot = UUID.randomUUID();
        UUID queueSpot = UUID.randomUUID();

        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), aiSpot));
        service.handleParkingSpotReviewFailed(reviewFailed(failedSpot, null));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                reportedSpot, ModerationReason.ILLEGAL_OR_RISKY, "danger"));
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), verifiedSpot, UUID.randomUUID(), UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), rejectedSpot, UUID.randomUUID(), UUID.randomUUID(), "REJECTED", NOW));
        service.decideSpotReview(new DecideSpotReviewCommand(queueSpot, UUID.randomUUID(),
                ModerationAction.APPROVE, null));
        assertThat(spotLocks.locked)
                .contains(aiSpot, failedSpot, reportedSpot, verifiedSpot, rejectedSpot, queueSpot);

        spotLocks.locked.clear();
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, aiSpot).orElseThrow().id();
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));
        assertThat(spotLocks.locked).containsOnly(aiSpot);
    }

    /**
     * The spot fails while parking-service answers whether the moderator submitted it; that call
     * runs before the spot's lock is taken. Each decision checks again under the lock and is
     * refused, instead of being recorded and sent for a spot that takes no decision.
     */
    @Test
    void aSpotThatFailsWhileParkingServiceAnswersRefusesTheDecision() {
        UUID caseSpot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), caseSpot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, caseSpot).orElseThrow().id();
        UUID queueSpot = UUID.randomUUID();
        spotSubmitters.whileAnswering =
                spot -> spotReviewFailures.record(spot, "STALE_BEFORE_PUBLICATION", NOW, NOW);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertThatThrownBy(() -> service.decideSpotReview(new DecideSpotReviewCommand(
                queueSpot, UUID.randomUUID(), ModerationAction.APPROVE, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);

        assertThat(spotSubmitters.askedAbout).containsExactly(caseSpot, queueSpot);
        assertThat(cases.byId.get(caseId).resolutionAction()).isNull();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, queueSpot)).isEmpty();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /**
     * A failure is recorded but its case is still open (a gap the handler did not close): the
     * expiry job's next pass closes it.
     */
    @Test
    void anOpenCaseOfARecordedReviewFailureClosesOnTheNextPass() {
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        UUID otherCaseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        spotReviewFailures.record(spot, "MODERATION_RETRIES_EXHAUSTED", NOW, NOW); // recorded, case left open
        outbox.events.clear();
        spotLocks.locked.clear();

        assertThat(service.findFailedSpotsWithAnOpenCase(10)).containsExactly(spot);
        assertThat(service.expireOpenCaseOfFailedSpot(spot)).isTrue();

        ModerationCase expired = cases.byId.get(caseId);
        assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(expired.expiryReason()).isEqualTo("MODERATION_RETRIES_EXHAUSTED");
        assertThat(expired.resolutionAction()).isNull();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(cases.byId.get(otherCaseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(spotLocks.locked).containsOnly(spot);
        // Nothing is left: the next pass finds nothing, and closing again changes nothing.
        assertThat(service.findFailedSpotsWithAnOpenCase(10)).isEmpty();
        assertThat(service.expireOpenCaseOfFailedSpot(spot)).isFalse();
    }

    @Test
    void aPassLeavesTheCaseOfASpotWhoseReviewDidNotFail() {
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot));

        assertThat(service.findFailedSpotsWithAnOpenCase(10)).isEmpty();
        assertThat(service.expireOpenCaseOfFailedSpot(spot)).isFalse();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot)).isPresent();
    }

    /**
     * The spot already had its own open case (a community verification), so the photo's case
     * stayed on the media (#821). When the spot's review ends, both close.
     */
    @Test
    void aPhotoCaseLeftBesideTheSpotsOwnCaseExpiresWithTheSpot() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), spot, UUID.randomUUID(), UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID spotCaseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        service.handleAiValidationCompleted(legalRiskWarning(media, null));
        UUID photoCaseId = cases.findActiveByTarget(ModerationTargetType.MEDIA, media).orElseThrow().id();

        service.handleAiValidationCompleted(legalRiskWarning(media, spot));

        assertThat(cases.byId).hasSize(2);
        assertThat(cases.byId.get(photoCaseId).targetType()).isEqualTo(ModerationTargetType.MEDIA);
        assertThat(cases.byId.get(photoCaseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(cases.byId.get(spotCaseId).status()).isEqualTo(ModerationStatus.OPEN);

        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));

        assertThat(cases.byId.values()).hasSize(2).allSatisfy(expired -> {
            assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
            assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        });
        assertThat(cases.byId.get(photoCaseId).targetType()).isEqualTo(ModerationTargetType.MEDIA);
    }

    /** A moderator decided before parking-service failed the spot as stale: the decision stands. */
    @Test
    void aCaseAModeratorAlreadyDecidedKeepsItsDecisionWhenTheSpotThenFails() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, spot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, "fine", false));
        ModerationStatus decidedStatus = cases.byId.get(caseId).status();
        outbox.events.clear();

        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));

        ModerationCase decided = cases.byId.get(caseId);
        assertThat(decided.status()).isEqualTo(decidedStatus).isNotEqualTo(ModerationStatus.EXPIRED);
        assertThat(decided.resolutionAction()).isEqualTo(ModerationAction.APPROVE);
        assertThat(decided.expiryReason()).isNull();
        assertThat(decisions.saved).hasSize(1);
        assertThat(outbox.events).isEmpty();
    }

    /** Opens a legal-risk case on the spot, then fails the spot's review; returns the case id. */
    private UUID expiredSpotCase(UUID spot) {
        UUID media = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(media, spot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        service.handleParkingSpotReviewFailed(reviewFailed(spot, media));
        outbox.events.clear();
        return caseId;
    }

    private static AiValidationCompletedEvent legalRiskWarning(UUID media, UUID spot) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "WARNING", 70, 55, 80, 70, List.of("FIRE_HYDRANT"), NOW);
    }

    private static ParkingSpotReviewFailedEvent reviewFailed(UUID spot, UUID media) {
        return new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot, media, "PENDING_REVIEW",
                "STALE_BEFORE_PUBLICATION", NOW);
    }

    // --- RBAC: admin-only actions are fail-closed at the service layer ------

    @Test
    void markFilledActionIsRejected() {
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.MARK_FILLED, "filled", true)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
    }

    @Test
    void nonAdminCannotSuspendUserThroughResolveCase() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "abuse", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        // Fail closed: nothing recorded or emitted.
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void nonAdminCannotApplyTrustOrScorePenalties() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.REDUCE_TRUST, "x", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.DEDUCT_POINTS, "x", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
    }

    @Test
    void nonAdminCannotResolveAppeals() {
        UUID targetUser = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, targetUser);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x", true));
        Appeal appeal = service.createAppeal(targetUser, caseId, "please reconsider");

        assertThatThrownBy(() -> service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "n", false))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
    }

    @Test
    void moderatorContentDecisionsRemainAllowedWithoutAdmin() {
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);

        ModerationCase resolved = service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.REJECT, "confirmed", false));

        assertThat(resolved.status()).isEqualTo(ModerationStatus.RESOLVED);
    }

    // --- an action is applied only to the kind of target it acts on ---------------------------

    @Test
    void anAccountActionOnASpotOrPhotoCaseIsRefusedAndTheCaseStaysOpen() {
        for (ModerationTargetType targetType : List.of(ModerationTargetType.PARKING_SPOT, ModerationTargetType.MEDIA)) {
            for (ModerationAction action : List.of(ModerationAction.SUSPEND_USER, ModerationAction.RESTORE_USER,
                    ModerationAction.REDUCE_TRUST, ModerationAction.DEDUCT_POINTS)) {
                UUID caseId = openSeriousCase(targetType, UUID.randomUUID());
                outbox.events.clear();

                assertThatThrownBy(() -> service.resolveCase(
                        new ResolveCaseCommand(caseId, UUID.randomUUID(), action, "fake photo", true)))
                        .isInstanceOf(ModerationException.class)
                        .extracting(e -> ((ModerationException) e).errorCode())
                        .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
                assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
            }
        }
        assertThat(decisions.saved).isEmpty();
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aSpotActionOnAnAccountCaseIsRefusedAndTheCaseStaysOpen() {
        for (ModerationAction action : List.of(ModerationAction.REJECT, ModerationAction.MARK_RISKY)) {
            UUID caseId = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
            outbox.events.clear();

            assertThatThrownBy(() -> service.resolveCase(
                    new ResolveCaseCommand(caseId, UUID.randomUUID(), action, null, true)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
            assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
            assertThat(outbox.events).isEmpty();
        }
        assertThat(decisions.saved).isEmpty();
    }

    // --- nobody decides a case about themselves ------------------------------------------------

    @Test
    void aModeratorCannotDecideOrTakeTheCaseAboutTheirOwnAccount() {
        UUID moderator = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, moderator);
        outbox.events.clear();

        assertThatThrownBy(() -> service.assignCase(caseId, moderator))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_CASE_DECISION);
        for (ModerationAction action : List.of(ModerationAction.APPROVE, ModerationAction.RESTORE_USER)) {
            assertThatThrownBy(() -> service.resolveCase(
                    new ResolveCaseCommand(caseId, moderator, action, null, true)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.OWN_CASE_DECISION);
        }
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(cases.byId.get(caseId).assignedModeratorId()).isNull();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false));
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.REJECTED);
    }

    @Test
    void aModeratorCannotTakeTheCaseAboutTheirOwnSpot() {
        UUID moderator = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        spotSubmitters.submitterBySpot.put(spot, moderator);

        assertThatThrownBy(() -> service.assignCase(caseId, moderator))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
        assertThat(cases.byId.get(caseId).assignedModeratorId()).isNull();

        UUID colleague = UUID.randomUUID();
        assertThat(service.assignCase(caseId, colleague).assignedModeratorId()).isEqualTo(colleague);
    }

    @Test
    void aModeratorCannotDecideTheCaseAboutAPhotoOfTheirOwnSpot() {
        UUID moderator = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        spotSubmitters.submitterBySpot.put(spot, moderator);
        UUID photoCase = openSeriousCase(ModerationTargetType.MEDIA, media);
        mediaSpots.link(media, spot, NOW);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(photoCase, moderator, ModerationAction.APPROVE, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
        assertThat(cases.byId.get(photoCase).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void anAdminCannotResolveTheirOwnAppeal() {
        UUID admin = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, admin);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.DEDUCT_POINTS, "x",
                true));
        Appeal appeal = service.createAppeal(admin, caseId, "not me");
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveAppeal(appeal.id(), admin, true, "fine", true))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_CASE_DECISION);
        assertThat(appeals.byId.get(appeal.id()).status()).isEqualTo(AppealStatus.OPEN);
        assertThat(outbox.events).isEmpty();
    }

    /** With a single staff account, a super admin can still close what is about them; the decision names them. */
    @Test
    void aSuperAdminMayDecideTheCaseAndTheAppealAboutTheirOwnAccount() {
        UUID superAdmin = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, superAdmin);

        assertThat(service.assignCase(caseId, superAdmin, true).assignedModeratorId()).isEqualTo(superAdmin);
        service.resolveCase(new ResolveCaseCommand(caseId, superAdmin, ModerationAction.DEDUCT_POINTS, "x", true,
                true));
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.RESOLVED);
        assertThat(decisions.saved).singleElement()
                .satisfies(d -> assertThat(d.moderatorId()).isEqualTo(superAdmin));

        Appeal appeal = service.createAppeal(superAdmin, caseId, "reconsider");
        Appeal resolved = service.resolveAppeal(appeal.id(), superAdmin, false, "stands", true, true);
        assertThat(resolved.status()).isEqualTo(AppealStatus.REJECTED);
        assertThat(resolved.resolverModeratorId()).isEqualTo(superAdmin);
    }

    /** The admin panel refuses it as well: a suspended super admin could not sign in to undo it. */
    @Test
    void aSuperAdminCannotSuspendTheirOwnAccountOnACase() {
        UUID superAdmin = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, superAdmin);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(caseId, superAdmin, ModerationAction.SUSPEND_USER, "x", true, true)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_CASE_DECISION);
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();

        // Closing the case stays possible, and another super admin can suspend the account.
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x",
                true, true));
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.RESOLVED);
    }

    @Test
    void aPhotoCaseCanOnlyBeDismissed() {
        for (ModerationAction action : List.of(ModerationAction.REJECT, ModerationAction.MARK_RISKY)) {
            UUID caseId = openSeriousCase(ModerationTargetType.MEDIA, UUID.randomUUID());
            outbox.events.clear();

            assertThatThrownBy(() -> service.resolveCase(
                    new ResolveCaseCommand(caseId, UUID.randomUUID(), action, null, false)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
            assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
            assertThat(outbox.events).isEmpty();
        }
        assertThat(decisions.saved).isEmpty();

        UUID dismissed = openSeriousCase(ModerationTargetType.MEDIA, UUID.randomUUID());
        service.resolveCase(new ResolveCaseCommand(dismissed, UUID.randomUUID(), ModerationAction.APPROVE, null,
                false));
        assertThat(cases.byId.get(dismissed).status()).isEqualTo(ModerationStatus.REJECTED);
    }

    @Test
    void takingAnOwnSpotCaseKnownLocallyIsRefusedWithoutAskingParking() {
        UUID moderator = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(moderator));
        spotSubmitters.askedAbout.clear();

        assertThatThrownBy(() -> service.assignCase(caseId, moderator))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
        assertThat(spotSubmitters.askedAbout).isEmpty();
    }

    @Test
    void takingACaseGoesThroughWhenParkingCannotSayWhoOwnsTheSpotButDecidingStillChecks() {
        UUID moderator = UUID.randomUUID();
        UUID spotCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        UUID media = UUID.randomUUID();
        UUID photoCase = openSeriousCase(ModerationTargetType.MEDIA, media);
        mediaSpots.link(media, UUID.randomUUID(), NOW);
        spotSubmitters.unavailable = true;

        assertThat(service.assignCase(spotCase, moderator).assignedModeratorId()).isEqualTo(moderator);
        assertThat(service.assignCase(photoCase, moderator).assignedModeratorId()).isEqualTo(moderator);

        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(spotCase, moderator, ModerationAction.REJECT, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.PARKING_UNAVAILABLE);
        assertThat(decisions.saved).isEmpty();
    }

    // --- reports: one voice per reporter, never about oneself ----------------------------------

    @Test
    void aReporterFeedsAnOpenCaseOnceWhateverTheReason() {
        UUID reporter = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UserReport first = service.createReport(new CreateReportCommand(reporter, ModerationTargetType.PARKING_SPOT,
                spot, ModerationReason.ILLEGAL_OR_RISKY, null));

        for (ModerationReason reason : List.of(ModerationReason.FAKE_PHOTO, ModerationReason.PRIVATE_PROPERTY)) {
            assertThatThrownBy(() -> service.createReport(new CreateReportCommand(reporter,
                    ModerationTargetType.PARKING_SPOT, spot, reason, null)))
                    .isInstanceOf(ModerationException.class)
                    .extracting(e -> ((ModerationException) e).errorCode())
                    .isEqualTo(ModerationErrorCode.DUPLICATE_REPORT);
        }

        assertThat(cases.byId).hasSize(1);
        assertThat(cases.byId.get(first.caseId()).reportCount()).isEqualTo(1);
        assertThat(reports.byId).hasSize(1);
    }

    @Test
    void aUserCannotReportTheirOwnAccountOrTheirOwnSpot() {
        UUID user = UUID.randomUUID();
        UUID ownSpot = UUID.randomUUID();
        Mockito.when(spotOwners.isOwnedBy(ownSpot, user)).thenReturn(true);

        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(user, ModerationTargetType.USER,
                user, ModerationReason.ABUSE_REPORT, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(user,
                ModerationTargetType.PARKING_SPOT, ownSpot, ModerationReason.PRIVATE_PROPERTY, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);

        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aUserCannotReportAPhotoOfTheirOwnSpot() {
        UUID user = UUID.randomUUID();
        UUID ownSpot = UUID.randomUUID();
        UUID photo = UUID.randomUUID();
        mediaSpots.link(photo, ownSpot, NOW);
        Mockito.when(spotOwners.isOwnedBy(ownSpot, user)).thenReturn(true);

        assertThatThrownBy(() -> service.createReport(new CreateReportCommand(user, ModerationTargetType.MEDIA,
                photo, ModerationReason.FAKE_PHOTO, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();

        // Anyone else may still report the photo.
        UserReport other = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.MEDIA, photo, ModerationReason.FAKE_PHOTO, null));
        assertThat(other.caseId()).isNotNull();
    }

    @Test
    void aUserCannotReportAPhotoOfTheirOwnSpotWhenOnlyParkingKnowsTheOwner() {
        UUID user = UUID.randomUUID();
        UUID ownSpot = UUID.randomUUID();
        UUID photo = UUID.randomUUID();
        mediaSpots.link(photo, ownSpot, NOW);
        spotSubmitters.submitterBySpot.put(ownSpot, user);

        assertThatThrownBy(() -> intake.file(new CreateReportCommand(user, ModerationTargetType.MEDIA,
                photo, ModerationReason.FAKE_PHOTO, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThat(spotSubmitters.askedAbout).containsExactly(ownSpot);
        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();

        UserReport other = intake.file(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.MEDIA,
                photo, ModerationReason.FAKE_PHOTO, null));
        assertThat(other.caseId()).isNotNull();
    }

    @Test
    void aPhotoReportIsTakenUncheckedWhileParkingCannotSayWhoSharedItsSpot() {
        UUID spot = UUID.randomUUID();
        UUID photo = UUID.randomUUID();
        mediaSpots.link(photo, spot, NOW);
        spotSubmitters.unavailable = true;

        UserReport report = intake.file(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.MEDIA,
                photo, ModerationReason.FAKE_PHOTO, null));

        assertThat(report.caseId()).isNotNull();
        assertThat(uncheckedReports).hasSize(1);
    }

    @Test
    void aQueueDecisionThatAnotherDecisionOvertookWhileItWaitedForTheSpotIsRefused() {
        UUID spot = UUID.randomUUID();
        UUID otherModerator = UUID.randomUUID();
        // The other decision commits while this one waits for the spot's lock.
        spotLocks.whileWaiting = () -> {
            ModerationCase decided = ModerationCase.openSpotReview(spot, NOW);
            decided.resolve(ModerationAction.APPROVE, null, NOW);
            cases.save(decided);
        };

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, otherModerator, ModerationAction.REJECT, "late")))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    // --- the review queue decides only spots parking-service knows ----------------------------

    @Test
    void aReviewDecisionOnASpotParkingDoesNotKnowIsNotFoundAndRecordsNothing() {
        UUID spot = UUID.randomUUID();
        spotSubmitters.unknownSpots.add(spot);

        assertThatThrownBy(() -> service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.SPOT_NOT_FOUND);
        assertThat(cases.byId).isEmpty();
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    // --- a queue decision answers the review, not the reports ----------------------------------

    @Test
    void aQueueDecisionLeavesACaseUsersReportedOpenForStaff() {
        UUID spot = UUID.randomUUID();
        UUID reportedCaseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        outbox.events.clear();

        ModerationCase decided = service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.APPROVE, "queue note"));

        assertThat(decided.id()).isEqualTo(ModerationCase.spotReviewCaseId(spot));
        assertThat(decided.resolutionAction()).isEqualTo(ModerationAction.APPROVE);
        ModerationCase reported = cases.byId.get(reportedCaseId);
        assertThat(reported.status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(reported.resolutionAction()).isNull();
        assertThat(reported.resolutionNote()).isNull();
        assertThat(decisions.saved).singleElement()
                .satisfies(d -> assertThat(d.caseId()).isEqualTo(decided.id()));
        assertThat(outbox.events).hasExactlyElementsOfTypes(
                ModerationCaseOpenedEvent.class,
                ModerationCaseResolvedEvent.class,
                ParkingSpotApprovedByModeratorEvent.class);
    }

    // --- reports name a spot parking-service knows and the reporter did not share -------------

    @Test
    void aReportAboutASpotParkingDoesNotKnowIsNotFoundAndOpensNothing() {
        UUID spot = UUID.randomUUID();
        spotSubmitters.unknownSpots.add(spot);

        assertThatThrownBy(() -> intake.file(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.PRIVATE_PROPERTY, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.SPOT_NOT_FOUND);
        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aReportAboutOnesOwnSpotIsRefusedWhenOnlyParkingKnowsTheOwner() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        spotSubmitters.submitterBySpot.put(spot, owner);

        assertThatThrownBy(() -> intake.file(new CreateReportCommand(owner,
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, null)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);
        assertThat(reports.byId).isEmpty();
        assertThat(cases.byId).isEmpty();
    }

    @Test
    void aReportAboutASpotWhoseOwnerModerationKnowsDoesNotAskParking() {
        UUID spot = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(UUID.randomUUID()));
        spotSubmitters.unknownSpots.add(spot);

        UserReport report = intake.file(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, null));

        assertThat(report.caseId()).isNotNull();
        assertThat(spotSubmitters.askedAbout).isEmpty();
    }

    @Test
    void aReportAboutASpotIsTakenUncheckedWhileParkingCannotAnswer() {
        UUID spot = UUID.randomUUID();
        spotSubmitters.unavailable = true;

        UserReport report = intake.file(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, "danger"));

        assertThat(report.caseId()).isNotNull();
        assertThat(cases.byId.get(report.caseId()).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(uncheckedReports).containsExactly(SpotSubmitterCheck.FailureKind.UNREACHABLE);
    }

    @Test
    void aReportTakenUncheckedIsCountedByWhyParkingGaveNoAnswer() {
        SpotSubmitterCheck wrongSecret = (spotId, userId) -> {
            throw new SpotSubmitterCheck.Unavailable(SpotSubmitterCheck.FailureKind.CLIENT_ERROR);
        };
        ReportIntake misconfigured = new ReportIntake(service, wrongSecret, spotOwners, mediaSpots,
                uncheckedReports::add);

        UserReport report = misconfigured.file(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), ModerationReason.WRONG_LOCATION, null));

        assertThat(report.id()).isNotNull();
        assertThat(uncheckedReports).containsExactly(SpotSubmitterCheck.FailureKind.CLIENT_ERROR);
    }

    @Test
    void aSeriousReportAboutAnAccountOrAPhotoLocksItsTarget() {
        UUID user = UUID.randomUUID();
        UUID media = UUID.randomUUID();

        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.USER, user,
                ModerationReason.ABUSE_REPORT, null));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.MEDIA, media,
                ModerationReason.FAKE_PHOTO, null));

        assertThat(lockedTargets).containsExactly(user, media);
    }

    // --- staff read the reports ---------------------------------------------------------------

    @Test
    void staffReadTheReportsBehindACaseAndTheReportsThatOpenedNoCase() {
        UUID spot = UUID.randomUUID();
        UUID firstReporter = UUID.randomUUID();
        UUID secondReporter = UUID.randomUUID();
        UserReport first = service.createReport(new CreateReportCommand(firstReporter,
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.ILLEGAL_OR_RISKY, "blocks the crossing"));
        UserReport second = service.createReport(new CreateReportCommand(secondReporter,
                ModerationTargetType.PARKING_SPOT, spot, ModerationReason.FAKE_PHOTO, "not this street"));
        UserReport caseless = service.createReport(new CreateReportCommand(firstReporter,
                ModerationTargetType.USER, UUID.randomUUID(), ModerationReason.SPAM_BEHAVIOR, "spam"));

        UUID staff = UUID.randomUUID();
        assertThat(service.listCaseReports(first.caseId(), staff, false, null, null))
                .extracting(UserReport::reporterUserId, UserReport::reason, UserReport::description)
                .containsExactlyInAnyOrder(
                        org.assertj.core.groups.Tuple.tuple(firstReporter, ModerationReason.ILLEGAL_OR_RISKY,
                                "blocks the crossing"),
                        org.assertj.core.groups.Tuple.tuple(secondReporter, ModerationReason.FAKE_PHOTO,
                                "not this street"));
        assertThat(second.caseId()).isEqualTo(first.caseId());
        assertThat(service.listReports(true, staff, false, null, null)).extracting(l -> l.report().id())
                .containsExactly(caseless.id());
        assertThat(service.listReports(false, staff, false, null, null)).hasSize(3)
                .allSatisfy(l -> assertThat(l.reporterWithheld())
                        .isEqualTo(l.report().targetType() == ModerationTargetType.PARKING_SPOT));
        assertThat(service.listReports(false, staff, true, null, null))
                .allSatisfy(l -> assertThat(l.reporterWithheld()).isFalse());
        assertThatThrownBy(() -> service.listCaseReports(UUID.randomUUID(), staff, false, null, null))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_FOUND);
    }

    @Test
    void aModeratorDoesNotReadWhoReportedTheirOwnAccountUnlessASuperAdmin() {
        UUID moderator = UUID.randomUUID();
        UserReport aboutModerator = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.USER, moderator, ModerationReason.ABUSE_REPORT, "about the moderator"));
        UserReport other = service.createReport(new CreateReportCommand(UUID.randomUUID(),
                ModerationTargetType.USER, UUID.randomUUID(), ModerationReason.ABUSE_REPORT, null));

        assertThatThrownBy(() -> service.listCaseReports(aboutModerator.caseId(), moderator, false, null, null))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.OWN_CASE_DECISION);
        assertThat(service.listReports(false, moderator, false, null, null)).extracting(l -> l.report().id())
                .containsExactly(other.id());
        // A super admin is exempt here, as from deciding the case.
        assertThat(service.listCaseReports(aboutModerator.caseId(), moderator, true, null, null))
                .extracting(UserReport::id).containsExactly(aboutModerator.id());
        assertThat(service.listReports(false, moderator, true, null, null)).hasSize(2);
    }

    @Test
    void aModeratorDoesNotReadWhoReportedTheirOwnSpot() {
        UUID moderator = UUID.randomUUID();
        UUID knownSpot = UUID.randomUUID();
        UUID askedSpot = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(knownSpot)).thenReturn(Optional.of(moderator));
        spotSubmitters.submitterBySpot.put(askedSpot, moderator);
        UUID knownCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, knownSpot);
        UUID askedCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, askedSpot);

        for (boolean superAdmin : List.of(false, true)) {
            for (UUID caseId : List.of(knownCase, askedCase)) {
                assertThatThrownBy(() -> service.listCaseReports(caseId, moderator, superAdmin, null, null))
                        .isInstanceOf(ModerationException.class)
                        .extracting(e -> ((ModerationException) e).errorCode())
                        .isEqualTo(ModerationErrorCode.OWN_SPOT_DECISION);
            }
        }
        // Reading fails closed: without parking-service's answer the reporters stay hidden.
        spotSubmitters.unavailable = true;
        UUID otherModerator = UUID.randomUUID();
        assertThatThrownBy(() -> service.listCaseReports(askedCase, otherModerator, false, null, null))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.PARKING_UNAVAILABLE);
    }

    // --- owner decisions 2026-12-10: who pays, what can be appealed, what an appeal gives back ---

    /** A moderator's rejection through a case names the spot's owner from spot_owners and stores it. */
    @Test
    void aRejectionOfAReportOnlyCaseNamesTheOwnerFromSpotOwnersAndStoresItOnTheCase() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);
        assertThat(cases.byId.get(caseId).ownerUserId()).isEqualTo(owner);
    }

    @Test
    void theOwnerIsNamedWhicheverSignalOpenedTheCaseFirst() {
        // Report first, then the community "illegal or risky" verification that knows the owner.
        UUID reportFirst = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(reportFirst)).thenReturn(Optional.of(owner));
        UUID reportCase = openSeriousCase(ModerationTargetType.PARKING_SPOT, reportFirst);
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), reportFirst, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        assertThat(cases.byId.get(reportCase).ownerUserId()).isNull();
        outbox.events.clear();
        service.resolveCase(new ResolveCaseCommand(reportCase, UUID.randomUUID(), ModerationAction.REJECT, null, false));
        assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);

        // The verification first: the case already names the owner.
        UUID verificationFirst = UUID.randomUUID();
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), verificationFirst, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID verificationCase = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, verificationFirst)
                .orElseThrow().id();
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT,
                verificationFirst, ModerationReason.ILLEGAL_OR_RISKY, null));
        outbox.events.clear();
        service.resolveCase(new ResolveCaseCommand(verificationCase, UUID.randomUUID(), ModerationAction.REJECT,
                null, false));
        assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);
    }

    @Test
    void aRejectionOfAnAiOpenedCaseNamesTheOwnerToo() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);
        assertThat(cases.byId.get(caseId).ownerUserId()).isEqualTo(owner);
    }

    @Test
    void aReviewQueueRejectionNamesNoOwnerEvenWhenModerationKnowsIt() {
        UUID spot = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(UUID.randomUUID()));

        ModerationCase decided = service.decideSpotReview(
                new DecideSpotReviewCommand(spot, UUID.randomUUID(), ModerationAction.REJECT, null));

        assertThat(rejectionEvent().ownerUserId()).isNull();
        assertThat(decided.ownerUserId()).isNull();
        assertThat(decided.appellant()).isNull();
    }

    @Test
    void aRejectionWhoseOwnerModerationDoesNotKnowNamesNobody() {
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        assertThat(rejectionEvent().ownerUserId()).isNull();
        assertThat(cases.byId.get(caseId).ownerUserId()).isNull();
    }

    /** MARK_RISKY is retired like MARK_FILLED. */
    @Test
    void markRiskyIsRefusedForNewDecisions() {
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(
                new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.MARK_RISKY, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aStoredMarkRiskyDecisionIsListedAndAppealableByTheSpotsOwner() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ModerationCase stored = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot, owner,
                ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, ModerationStatus.RESOLVED, null, 1,
                ModerationAction.MARK_RISKY, null, NOW.minusSeconds(60), NOW.minusSeconds(60), NOW.minusSeconds(60),
                0L);
        cases.save(stored);

        CaseAboutUser listed = caseAbout(service.getCasesAboutUser(owner), stored.id());
        assertThat(listed.appealable()).isTrue();
        assertThat(service.createAppeal(owner, stored.id(), "it was legal").caseId()).isEqualTo(stored.id());
    }

    /** Assigning a case another moderator holds needs an explicit take-over. */
    @Test
    void assigningACaseAnotherModeratorHoldsNeedsATakeOver() {
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, UUID.randomUUID());
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        service.assignCase(caseId, first);

        assertThatThrownBy(() -> service.assignCase(caseId, second))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_ASSIGNED);
        assertThat(cases.byId.get(caseId).assignedModeratorId()).isEqualTo(first);

        assertThat(service.assignCase(caseId, first).assignedModeratorId()).isEqualTo(first);
        assertThat(service.assignCase(caseId, second, false, true).assignedModeratorId()).isEqualTo(second);
    }

    /** The owner of a rejected spot reads the decision, its deadline, and appeals it. */
    @Test
    void theOwnerOfARejectedSpotCanReadAndAppealTheRejection() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        CaseAboutUser listed = caseAbout(service.getCasesAboutUser(owner), caseId);
        assertThat(listed.appealable()).isTrue();
        assertThat(listed.appealDeadline()).isEqualTo(NOW.plus(Duration.ofDays(30)));
        assertThat(service.getCasesAboutUser(UUID.randomUUID())).isEmpty();
        assertThatThrownBy(() -> service.createAppeal(UUID.randomUUID(), caseId, "not mine"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_FOUND);

        service.createAppeal(owner, caseId, "the spot was legal");
        assertThat(caseAbout(service.getCasesAboutUser(owner), caseId).appealable()).isFalse();
    }

    @Test
    void anApprovedSpotIsNotADecisionAboutItsOwner() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), spot, owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false));

        assertThat(service.getCasesAboutUser(owner)).isEmpty();
        assertThatThrownBy(() -> service.createAppeal(owner, caseId, "?"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_FOUND);
    }

    @Test
    void aDecisionCanBeAppealedOnlyWithinTheWindow() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.DEDUCT_POINTS, "x",
                true));

        now = NOW.plus(Duration.ofDays(30));
        buildService();
        assertThat(caseAbout(service.getCasesAboutUser(user), caseId).appealable()).isTrue();

        now = NOW.plus(Duration.ofDays(30)).plusSeconds(1);
        buildService();
        CaseAboutUser late = caseAbout(service.getCasesAboutUser(user), caseId);
        assertThat(late.appealable()).isFalse();
        assertThat(late.appealDeadline()).isEqualTo(NOW.plus(Duration.ofDays(30)));
        assertThatThrownBy(() -> service.createAppeal(user, caseId, "late"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_APPEALABLE);
    }

    @Test
    void aZeroWindowClosesNewAppeals() {
        appealWindow = Duration.ZERO;
        buildService();
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x",
                true));

        CaseAboutUser closed = caseAbout(service.getCasesAboutUser(user), caseId);
        assertThat(closed.appealable()).isFalse();
        // No date suggests an open window.
        assertThat(closed.appealDeadline()).isNull();
        assertThatThrownBy(() -> service.createAppeal(user, caseId, "now"))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_NOT_APPEALABLE);
    }

    @Test
    void aSpotActionStoredOnAnAccountCaseCannotBeAppealed() {
        UUID user = UUID.randomUUID();
        ModerationCase stored = new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER, user, null,
                ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH, ModerationStatus.RESOLVED, null, 1,
                ModerationAction.REJECT, null, NOW, NOW, NOW, 0L);
        cases.save(stored);

        CaseAboutUser listed = caseAbout(service.getCasesAboutUser(user), stored.id());
        assertThat(listed.appealable()).isFalse();
        assertThat(listed.appealDeadline()).isNull();
    }

    @Test
    void theResolutionEventSaysTheOwnerCanAppealARejectionThatNamesThem() {
        UUID spot = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(UUID.randomUUID()));
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));

        assertThat(outbox.events).filteredOn(ModerationCaseResolvedEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((ModerationCaseResolvedEvent) e).appealable()).isTrue());
    }

    /** An accepted appeal reverses the decision exactly once. */
    @Test
    void acceptingASpotRejectionAppealAnnouncesTheReversal() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));
        Appeal appeal = service.createAppeal(owner, caseId, "legal spot");
        outbox.events.clear();
        UUID admin = UUID.randomUUID();

        service.resolveAppeal(appeal.id(), admin, true, "agreed", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class,
                ModerationDecisionReversedEvent.class);
        ModerationDecisionReversedEvent reversed = (ModerationDecisionReversedEvent) outbox.events.get(1);
        assertThat(reversed.appealId()).isEqualTo(appeal.id());
        assertThat(reversed.caseId()).isEqualTo(caseId);
        assertThat(reversed.userId()).isEqualTo(owner);
        assertThat(reversed.targetType()).isEqualTo("PARKING_SPOT");
        assertThat(reversed.targetId()).isEqualTo(spot);
        assertThat(reversed.resolutionAction()).isEqualTo("REJECT");
        assertThat(reversed.occurredAt()).isEqualTo(NOW);
        assertThat(reversed.caseReason()).isEqualTo(cases.byId.get(caseId).reason().name());
        assertThat(reversed.caseResolvedAt()).isEqualTo(cases.byId.get(caseId).resolvedAt()).isNotNull();
        assertThat(reversed.aggregateId()).isEqualTo(caseId);
        assertThat(reversed.eventId()).isEqualTo(ModerationDecisionReversedEvent.of(appeal,
                cases.byId.get(caseId), NOW).eventId());

        outbox.events.clear();
        assertThatThrownBy(() -> service.resolveAppeal(appeal.id(), admin, true, "again", true))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.INVALID_APPEAL_STATE);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aRejectedAppealReversesNothing() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.DEDUCT_POINTS, "x",
                true));
        Appeal appeal = service.createAppeal(user, caseId, "no");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), false, "stands", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class);
    }

    @Test
    void acceptingASuspensionAppealReversesItAndRestoresTheAccount() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x",
                true));
        Appeal appeal = service.createAppeal(user, caseId, "sorry");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class,
                ModerationDecisionReversedEvent.class, UserRestoredEvent.class);
        assertThat(((UserRestoredEvent) outbox.events.get(2)).caseId()).isEqualTo(caseId);
    }

    @Test
    void withReversalsSwitchedOffAnAcceptedAppealStillLiftsTheSuspension() {
        reversalEnabled = false;
        buildService();
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.SUSPEND_USER, "x",
                true));
        Appeal appeal = service.createAppeal(user, caseId, "sorry");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class, UserRestoredEvent.class);
    }

    // --- D-A5: a restore lifts only the suspension in force -----------------

    /** The case id of a restore that names no decision (D-A5), as an admin-panel restore sends it. */
    private static final UUID NO_CASE = new UUID(0L, 0L);

    /** Opens a case about the account and decides it with the action at the given time; the clock goes back to NOW. */
    private UUID decideAccountCase(UUID user, ModerationAction action, Instant at) {
        now = at;
        try {
            UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
            service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), action, "x", true));
            return caseId;
        } finally {
            now = NOW;
        }
    }

    /**
     * A moderator's RESTORE_USER decision is an explicit restore of the account (D-A5): it names no case, as an
     * admin-panel restore does, so auth-service lifts the suspension in force whatever decision set it.
     */
    @Test
    void aModeratorsRestoreOnAnotherCaseThanTheSuspensionsNamesNoCase() {
        UUID user = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        UUID suspension = decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        UUID restore = openSeriousCase(ModerationTargetType.USER, user);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(restore, moderator, ModerationAction.RESTORE_USER, "lifted", true));

        assertThat(restore).isNotEqualTo(suspension);
        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).singleElement()
                .satisfies(e -> {
                    UserRestoredEvent restored = (UserRestoredEvent) e;
                    assertThat(restored.caseId()).isEqualTo(NO_CASE);
                    assertThat(restored.userId()).isEqualTo(user);
                    assertThat(restored.moderatorId()).isEqualTo(moderator);
                });
    }

    /**
     * The accepted appeal of the suspension in force restores the account with its case id (D-A5), also when an
     * older suspension of the account was lifted before it.
     */
    @Test
    void anAcceptedAppealOfTheSuspensionInForceSendsItsCaseId() {
        UUID user = UUID.randomUUID();
        decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(900));
        decideAccountCase(user, ModerationAction.RESTORE_USER, NOW.minusSeconds(600));
        UUID inForce = decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal appeal = service.createAppeal(user, inForce, "please");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class,
                ModerationDecisionReversedEvent.class, UserRestoredEvent.class);
        UserRestoredEvent restored = (UserRestoredEvent) outbox.events.get(2);
        assertThat(restored.caseId()).isEqualTo(inForce);
        assertThat(restored.userId()).isEqualTo(user);
    }

    /**
     * An older suspension's appeal accepted while a newer suspension is in force gives back what the older decision
     * cost (D-A4) and sends no UserRestored: the newer suspension stands (D-A5).
     */
    @Test
    void anAcceptedAppealOfAnOlderSuspensionWhileANewerIsInForceSendsNoRestore() {
        UUID user = UUID.randomUUID();
        UUID older = decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal appeal = service.createAppeal(user, older, "the first one was wrong");
        outbox.events.clear();

        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class,
                ModerationDecisionReversedEvent.class);
        assertThat(((ModerationDecisionReversedEvent) outbox.events.get(1)).caseId()).isEqualTo(older);
    }

    /**
     * An admin-panel suspension recorded as a case (C3) is in force like a moderator's: an older suspension's
     * accepted appeal sends no UserRestored, and the admin-panel case's own accepted appeal sends its id.
     */
    @Test
    void anAdminPanelSuspensionRecordedAsACaseIsInForce() {
        UUID user = UUID.randomUUID();
        UUID older = decideAccountCase(user, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        UUID adminPanel = UUID.randomUUID();
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), adminPanel, user,
                UUID.randomUUID(), NOW.minusSeconds(300), "ADMIN_PANEL"));
        Appeal olderAppeal = service.createAppeal(user, older, "the first one was wrong");
        Appeal adminPanelAppeal = service.createAppeal(user, adminPanel, "and this one");
        outbox.events.clear();

        service.resolveAppeal(olderAppeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).hasExactlyElementsOfTypes(AppealResolvedEvent.class,
                ModerationDecisionReversedEvent.class);

        outbox.events.clear();
        service.resolveAppeal(adminPanelAppeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((UserRestoredEvent) e).caseId()).isEqualTo(adminPanel));
    }

    /**
     * C3 amendment ("Appeal outcome"): AppealResolved says whether the appeal restored the account, from the same
     * in-force check that sends UserRestored with the case id (D-A5): true for the suspension in force, false when a
     * newer suspension stands, and false for a rejection.
     */
    @Test
    void appealResolvedSaysWhetherTheAppealRestoredTheAccount() {
        UUID inForceUser = UUID.randomUUID();
        UUID inForce = decideAccountCase(inForceUser, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal inForceAppeal = service.createAppeal(inForceUser, inForce, "please");
        UUID newerStandsUser = UUID.randomUUID();
        UUID older = decideAccountCase(newerStandsUser, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        decideAccountCase(newerStandsUser, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal olderAppeal = service.createAppeal(newerStandsUser, older, "the first one was wrong");
        UUID rejectedUser = UUID.randomUUID();
        UUID rejectedCase = decideAccountCase(rejectedUser, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal rejected = service.createAppeal(rejectedUser, rejectedCase, "no");
        outbox.events.clear();

        service.resolveAppeal(inForceAppeal.id(), UUID.randomUUID(), true, "ok", true);
        service.resolveAppeal(olderAppeal.id(), UUID.randomUUID(), true, "ok", true);
        service.resolveAppeal(rejected.id(), UUID.randomUUID(), false, "stands", true);

        assertThat(outbox.events).filteredOn(AppealResolvedEvent.class::isInstance)
                .map(AppealResolvedEvent.class::cast)
                .extracting(AppealResolvedEvent::appealId, AppealResolvedEvent::accountRestored)
                .containsExactly(tuple(inForceAppeal.id(), true), tuple(olderAppeal.id(), false),
                        tuple(rejected.id(), false));
        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance)
                .extracting(e -> ((UserRestoredEvent) e).caseId())
                .as("true exactly where UserRestored names the case").containsExactly(inForce);
    }

    /**
     * Once the suspension in force was lifted, by a moderator's restore or by its own accepted appeal, no
     * suspension is in force: an appeal accepted after that gives back what its decision cost and sends no
     * UserRestored (D-A5).
     */
    @Test
    void anAppealAcceptedWhenNoSuspensionIsInForceSendsNoRestore() {
        UUID restoredByAModerator = UUID.randomUUID();
        UUID lifted = decideAccountCase(restoredByAModerator, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        decideAccountCase(restoredByAModerator, ModerationAction.RESTORE_USER, NOW.minusSeconds(300));
        Appeal afterTheRestore = service.createAppeal(restoredByAModerator, lifted, "please");

        UUID appealedTwice = UUID.randomUUID();
        UUID older = decideAccountCase(appealedTwice, ModerationAction.SUSPEND_USER, NOW.minusSeconds(600));
        UUID newer = decideAccountCase(appealedTwice, ModerationAction.SUSPEND_USER, NOW.minusSeconds(300));
        Appeal newerAppeal = service.createAppeal(appealedTwice, newer, "please");
        Appeal olderAppeal = service.createAppeal(appealedTwice, older, "and this one");
        service.resolveAppeal(newerAppeal.id(), UUID.randomUUID(), true, "ok", true);
        outbox.events.clear();

        service.resolveAppeal(afterTheRestore.id(), UUID.randomUUID(), true, "ok", true);
        service.resolveAppeal(olderAppeal.id(), UUID.randomUUID(), true, "ok", true);

        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).isEmpty();
        assertThat(outbox.events).filteredOn(ModerationDecisionReversedEvent.class::isInstance)
                .extracting(e -> ((ModerationDecisionReversedEvent) e).caseId())
                .containsExactly(lifted, older);
    }

    /**
     * Suspending, restoring and accepting a suspension's appeal take the account's lock, as recording an
     * admin-panel suspension does, so an appeal accepted while another decision on the account is made either
     * sees that decision or comes before it (D-A5).
     */
    @Test
    void suspendingRestoringAndAcceptingASuspensionsAppealTakeTheAccountsLock() {
        UUID user = UUID.randomUUID();
        UUID suspension = openSeriousCase(ModerationTargetType.USER, user);
        lockedTargets.clear();
        service.resolveCase(new ResolveCaseCommand(suspension, UUID.randomUUID(), ModerationAction.SUSPEND_USER,
                "x", true));
        assertThat(lockedTargets).containsExactly(user);

        Appeal appeal = service.createAppeal(user, suspension, "please");
        lockedTargets.clear();
        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);
        assertThat(lockedTargets).containsExactly(user);

        UUID restore = openSeriousCase(ModerationTargetType.USER, user);
        lockedTargets.clear();
        service.resolveCase(new ResolveCaseCommand(restore, UUID.randomUUID(), ModerationAction.RESTORE_USER,
                "x", true));
        assertThat(lockedTargets).containsExactly(user);
    }

    /**
     * Every use case that takes both the owner fence and an account's lock takes the fence first: a serious report
     * about the account, suspending and restoring it through a case, and recording an admin-panel suspension. Account
     * erasure waits for the fence alone, exclusively, so no two of them wait on each other in reverse order.
     */
    @Test
    void theOwnerFenceIsTakenBeforeTheAccountsLock() {
        UUID user = UUID.randomUUID();

        locksInOrder.clear();
        UUID suspension = openSeriousCase(ModerationTargetType.USER, user);
        assertFenceBeforeLock(user);

        locksInOrder.clear();
        service.resolveCase(new ResolveCaseCommand(suspension, UUID.randomUUID(), ModerationAction.SUSPEND_USER,
                "x", true));
        assertFenceBeforeLock(user);

        UUID restore = openSeriousCase(ModerationTargetType.USER, user);
        locksInOrder.clear();
        service.resolveCase(new ResolveCaseCommand(restore, UUID.randomUUID(), ModerationAction.RESTORE_USER,
                "x", true));
        assertFenceBeforeLock(user);

        locksInOrder.clear();
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), user,
                UUID.randomUUID(), NOW.minusSeconds(60), "ADMIN_PANEL"));
        assertFenceBeforeLock(user);
    }

    private void assertFenceBeforeLock(UUID user) {
        assertThat(locksInOrder).contains("lock " + user);
        assertThat(locksInOrder.indexOf("fence " + user)).as("owner fence taken before the account's lock: %s",
                locksInOrder).isNotNegative().isLessThan(locksInOrder.indexOf("lock " + user));
    }

    // --- Erased staff and erased accounts (D-P7) ---

    /** An erased staff member is not recorded as a decider again: their case decision is refused, as their take is. */
    @Test
    void anErasedModeratorCannotResolveACase() {
        UUID moderator = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        erasedUsers.add(moderator);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(caseId, moderator,
                ModerationAction.APPROVE, "x", false)))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);

        assertThat(decisions.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
    }

    /** An erased admin is not recorded as an appeal's resolver: their decision on the appeal is refused. */
    @Test
    void anErasedAdminCannotResolveAnAppeal() {
        UUID user = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        Appeal appeal = service.createAppeal(user, decideAccountCase(user, ModerationAction.SUSPEND_USER,
                NOW.minusSeconds(600)), "please");
        erasedUsers.add(admin);
        outbox.events.clear();

        assertThatThrownBy(() -> service.resolveAppeal(appeal.id(), admin, true, "ok", true))
                .isInstanceOf(ModerationException.class)
                .extracting(ex -> ((ModerationException) ex).errorCode())
                .isEqualTo(ModerationErrorCode.FORBIDDEN);

        Appeal stored = appeals.findById(appeal.id()).orElseThrow();
        assertThat(stored.status()).isEqualTo(AppealStatus.OPEN);
        assertThat(stored.resolverModeratorId()).isNull();
        assertThat(outbox.events).isEmpty();
    }

    /**
     * A case row that still names an erased account (left by a write-back before erasure raised the case version)
     * cannot suspend, restore or penalise it: the owner fence says the account is erased, and the decision is
     * refused before anything is recorded or sent.
     */
    @Test
    void anAccountDecisionAboutAnErasedAccountIsRefused() {
        for (ModerationAction action : List.of(ModerationAction.SUSPEND_USER, ModerationAction.RESTORE_USER,
                ModerationAction.DEDUCT_POINTS)) {
            UUID user = UUID.randomUUID();
            UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
            erasedUsers.add(user);
            outbox.events.clear();

            assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), action,
                    "x", true)))
                    .as(action.name())
                    .isInstanceOf(ModerationException.class)
                    .extracting(ex -> ((ModerationException) ex).errorCode())
                    .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
            assertThat(cases.byId.get(caseId).status()).as(action.name()).isEqualTo(ModerationStatus.OPEN);
        }
        assertThat(decisions.saved).isEmpty();
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /**
     * A case about an account erased while it was open names the sentinel, as the retry after the erasure's 409
     * reloads it: suspending, restoring or penalising the sentinel is refused, with no decision, violation or event,
     * and staff can still dismiss the case.
     */
    @Test
    void anAccountDecisionAboutTheSentinelIsRefusedAndTheCaseCanStillBeDismissed() {
        UUID caseId = openSeriousCase(ModerationTargetType.USER, AccountErasureHandler.ERASED_USER_SENTINEL);
        outbox.events.clear();

        for (ModerationAction action : List.of(ModerationAction.SUSPEND_USER, ModerationAction.RESTORE_USER,
                ModerationAction.REDUCE_TRUST)) {
            assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), action,
                    "x", true)))
                    .as(action.name())
                    .isInstanceOf(ModerationException.class)
                    .extracting(ex -> ((ModerationException) ex).errorCode())
                    .isEqualTo(ModerationErrorCode.INVALID_CASE_STATE);
        }
        assertThat(decisions.saved).isEmpty();
        assertThat(violations.saved).isEmpty();
        assertThat(outbox.events).isEmpty();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, "erased",
                true));
        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.REJECTED);
    }

    /**
     * A case row that still names an erased account can still be dismissed, and the event names the sentinel, never
     * the erased id (D-P7): an erased id does not reach Kafka again.
     */
    @Test
    void dismissingACaseAboutAnErasedAccountNamesTheSentinel() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        erasedUsers.add(user);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, "erased",
                false));

        assertThat(outbox.events).singleElement().isInstanceOfSatisfying(ModerationCaseResolvedEvent.class,
                resolved -> assertThat(resolved.targetId()).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL));
    }

    /** A case erasure left open names the sentinel: its dismissal names the sentinel too. */
    @Test
    void dismissingACaseAboutTheSentinelNamesTheSentinel() {
        UUID caseId = openSeriousCase(ModerationTargetType.USER, AccountErasureHandler.ERASED_USER_SENTINEL);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.APPROVE, "erased",
                false));

        assertThat(outbox.events).singleElement().isInstanceOfSatisfying(ModerationCaseResolvedEvent.class,
                resolved -> assertThat(resolved.targetId()).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL));
    }

    /**
     * An appeal row that still names its erased appellant can still be decided: its events name the sentinel, and
     * nothing restores the erased account (D-P7).
     */
    @Test
    void decidingTheAppealOfAnErasedAppellantNamesTheSentinelAndRestoresNothing() {
        UUID accepted = UUID.randomUUID();
        UUID rejected = UUID.randomUUID();
        Appeal acceptedAppeal = service.createAppeal(accepted, decideAccountCase(accepted,
                ModerationAction.SUSPEND_USER, NOW.minusSeconds(600)), "please");
        Appeal rejectedAppeal = service.createAppeal(rejected, decideAccountCase(rejected,
                ModerationAction.SUSPEND_USER, NOW.minusSeconds(600)), "please");
        erasedUsers.add(accepted);
        erasedUsers.add(rejected);
        outbox.events.clear();

        service.resolveAppeal(acceptedAppeal.id(), UUID.randomUUID(), true, "ok", true);
        service.resolveAppeal(rejectedAppeal.id(), UUID.randomUUID(), false, "no", true);

        UUID sentinel = AccountErasureHandler.ERASED_USER_SENTINEL;
        assertThat(outbox.events).filteredOn(AppealResolvedEvent.class::isInstance).hasSize(2)
                .allSatisfy(e -> assertThat(((AppealResolvedEvent) e).userId()).isEqualTo(sentinel));
        assertThat(outbox.events).filteredOn(ModerationDecisionReversedEvent.class::isInstance).singleElement()
                .isInstanceOfSatisfying(ModerationDecisionReversedEvent.class, reversed -> {
                    assertThat(reversed.userId()).isEqualTo(sentinel);
                    assertThat(reversed.targetId()).isEqualTo(sentinel);
                });
        assertThat(outbox.events).noneMatch(UserRestoredEvent.class::isInstance);
        assertThat(outbox.events).hasSize(3);
    }

    /**
     * A spot case that still names its erased owner, or names the sentinel, can still be decided: the decision
     * names no owner, as one from the review queue does, so nobody is charged or told and no erased id is sent.
     */
    @Test
    void decidingASpotCaseOfAnErasedOwnerNamesNoOwner() {
        UUID erasedOwner = UUID.randomUUID();
        UUID rejectedSpot = UUID.randomUUID();
        UUID approvedSpot = UUID.randomUUID();
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(
                UUID.randomUUID(), rejectedSpot, erasedOwner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(UUID.randomUUID(), approvedSpot,
                AccountErasureHandler.ERASED_USER_SENTINEL, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        UUID rejectedCase = cases.byId.values().stream().filter(c -> c.targetId().equals(rejectedSpot))
                .findFirst().orElseThrow().id();
        UUID approvedCase = cases.byId.values().stream().filter(c -> c.targetId().equals(approvedSpot))
                .findFirst().orElseThrow().id();
        erasedUsers.add(erasedOwner);
        outbox.events.clear();

        service.resolveCase(new ResolveCaseCommand(rejectedCase, UUID.randomUUID(), ModerationAction.REJECT,
                "confirmed", false));
        service.resolveCase(new ResolveCaseCommand(approvedCase, UUID.randomUUID(), ModerationAction.APPROVE,
                "fine", false));

        assertThat(outbox.events).filteredOn(ParkingSpotRejectedByModeratorEvent.class::isInstance).singleElement()
                .isInstanceOfSatisfying(ParkingSpotRejectedByModeratorEvent.class,
                        emitted -> assertThat(emitted.ownerUserId()).isNull());
        assertThat(outbox.events).filteredOn(ParkingSpotApprovedByModeratorEvent.class::isInstance).singleElement()
                .isInstanceOfSatisfying(ParkingSpotApprovedByModeratorEvent.class,
                        emitted -> assertThat(emitted.ownerUserId()).isNull());
    }

    @Test
    void staffSeeTheAppealedDecisionBesideEachAppeal() {
        UUID user = UUID.randomUUID();
        UUID caseId = openSeriousCase(ModerationTargetType.USER, user);
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REDUCE_TRUST, "x",
                true));
        Appeal appeal = service.createAppeal(user, caseId, "why");

        assertThat(service.casesOfAppeals(List.of(appeal))).containsOnlyKeys(caseId)
                .extractingByKey(caseId).satisfies(c -> assertThat(c.resolutionAction())
                        .isEqualTo(ModerationAction.REDUCE_TRUST));
    }

    /**
     * A list of reports reads the states of the cases it fed at once: one read for the whole list, whatever the
     * number of reports and cases, and none for a list without a case.
     */
    @Test
    void theCaseStatusesOfAListOfReportsAreReadAtOnce() {
        UUID openCase = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        UUID closedCase = openSeriousCase(ModerationTargetType.USER, UUID.randomUUID());
        service.resolveCase(new ResolveCaseCommand(closedCase, UUID.randomUUID(), ModerationAction.REDUCE_TRUST, "x",
                true));
        List<UserReport> listed = List.of(reportOnCase(openCase), reportOnCase(openCase), reportOnCase(closedCase),
                reportOnCase(null));
        int before = cases.findAllByIdCalls;

        assertThat(service.caseStatusesOf(listed)).containsOnly(
                Map.entry(openCase, ModerationStatus.OPEN), Map.entry(closedCase, ModerationStatus.RESOLVED));
        assertThat(cases.findAllByIdCalls - before).isEqualTo(1);

        assertThat(service.caseStatusesOf(List.of(reportOnCase(null)))).isEmpty();
        assertThat(cases.findAllByIdCalls - before).isEqualTo(1);
    }

    private static UserReport reportOnCase(UUID caseId) {
        return new UserReport(UUID.randomUUID(), UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(),
                ModerationReason.ABUSE_REPORT, "abusive messages", caseId, Instant.parse("2026-06-08T12:00:00Z"));
    }

    /** An admin-panel suspension is recorded as a decided case about the account. */
    @Test
    void anAdminPanelSuspensionBecomesADecidedCaseTheUserCanAppeal() {
        UUID user = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        Instant suspendedAt = NOW.minusSeconds(120);

        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), caseId, user, admin,
                suspendedAt, "ADMIN_PANEL"));

        ModerationCase recorded = cases.byId.get(caseId);
        assertThat(recorded.targetType()).isEqualTo(ModerationTargetType.USER);
        assertThat(recorded.targetId()).isEqualTo(user);
        assertThat(recorded.status()).isEqualTo(ModerationStatus.RESOLVED);
        assertThat(recorded.resolutionAction()).isEqualTo(ModerationAction.SUSPEND_USER);
        assertThat(recorded.resolvedAt()).isEqualTo(suspendedAt);
        assertThat(recorded.reportCount()).isZero();
        assertThat(decisions.saved).singleElement().satisfies(d -> {
            assertThat(d.moderatorId()).isEqualTo(admin);
            assertThat(d.caseId()).isEqualTo(caseId);
        });
        assertThat(outbox.events).isEmpty();

        CaseAboutUser listed = caseAbout(service.getCasesAboutUser(user), caseId);
        assertThat(listed.appealable()).isTrue();
        Appeal appeal = service.createAppeal(user, caseId, "please");
        outbox.events.clear();
        service.resolveAppeal(appeal.id(), UUID.randomUUID(), true, "ok", true);
        assertThat(outbox.events).filteredOn(UserRestoredEvent.class::isInstance).singleElement()
                .satisfies(e -> assertThat(((UserRestoredEvent) e).caseId()).isEqualTo(caseId));
    }

    @Test
    void anAdminPanelSuspensionIsRecordedOnceAndOtherSuspensionsAreIgnored() {
        UUID user = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        AccountSuspendedEvent event = new AccountSuspendedEvent(UUID.randomUUID(), caseId, user, UUID.randomUUID(),
                NOW, "ADMIN_PANEL");
        service.handleAccountSuspended(event);
        service.handleAccountSuspended(event);
        // auth-service's re-emission of current suspensions: a new event id, the same case id.
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), caseId, user, UUID.randomUUID(),
                NOW, "ADMIN_PANEL"));
        assertThat(cases.byId).containsOnlyKeys(caseId);
        assertThat(decisions.saved).hasSize(1);

        // This service's own UserSuspended (no origin), the all-zero id, and an erased user add nothing.
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), NOW, null));
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), new UUID(0, 0),
                UUID.randomUUID(), UUID.randomUUID(), NOW, "ADMIN_PANEL"));
        // An all-zero admin id is no decider: the case is recorded without a decision row.
        UUID undecided = UUID.randomUUID();
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), undecided, UUID.randomUUID(),
                new UUID(0, 0), NOW, "ADMIN_PANEL"));
        assertThat(cases.byId).containsKey(undecided);
        assertThat(decisions.saved).hasSize(1);
        cases.byId.remove(undecided);
        UUID erased = UUID.randomUUID();
        erasedUsers.add(erased);
        service.handleAccountSuspended(new AccountSuspendedEvent(UUID.randomUUID(), UUID.randomUUID(), erased,
                UUID.randomUUID(), NOW, "ADMIN_PANEL"));
        assertThat(cases.byId).containsOnlyKeys(caseId);
        assertThat(outbox.events).isEmpty();
    }

    /** A spot that ended while published leaves its case open and decidable; staff see the end. */
    @Test
    void aSpotThatEndedKeepsItsCaseOpenAndShowsTheEnd() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Mockito.when(spotOwners.findOwner(spot)).thenReturn(Optional.of(owner));
        UUID caseId = openSeriousCase(ModerationTargetType.PARKING_SPOT, spot);
        Instant endedAt = NOW.minusSeconds(30);

        service.handleParkingSpotEnded("ParkingSpotExpired",
                new ParkingSpotEndedEvent(UUID.randomUUID(), spot, "ACTIVE", null, endedAt));
        service.handleParkingSpotEnded("ParkingSpotClaimed",
                new ParkingSpotEndedEvent(UUID.randomUUID(), spot, null, null, NOW));

        assertThat(cases.byId.get(caseId).status()).isEqualTo(ModerationStatus.OPEN);
        assertThat(service.spotEndingsOf(List.of(cases.byId.get(caseId)))).extractingByKey(spot)
                .satisfies(ending -> {
                    assertThat(ending.reason()).isEqualTo("EXPIRED");
                    assertThat(ending.endedAt()).isEqualTo(endedAt);
                });

        outbox.events.clear();
        service.resolveCase(new ResolveCaseCommand(caseId, UUID.randomUUID(), ModerationAction.REJECT, null, false));
        assertThat(rejectionEvent().ownerUserId()).isEqualTo(owner);
    }

    @Test
    void spotEndsKeepTheirKindAndAnUndoneClaimIsForgotten() {
        UUID filled = UUID.randomUUID();
        UUID suspended = UUID.randomUUID();
        UUID claimed = UUID.randomUUID();
        service.handleParkingSpotEnded("ParkingSpotMarkedFilled",
                new ParkingSpotEndedEvent(UUID.randomUUID(), filled, null, null, NOW));
        service.handleParkingSpotEnded("ParkingSpotExpired",
                new ParkingSpotEndedEvent(UUID.randomUUID(), suspended, "ACTIVE", "OWNER_SUSPENDED", NOW));
        service.handleParkingSpotEnded("ParkingSpotClaimed",
                new ParkingSpotEndedEvent(UUID.randomUUID(), claimed, null, null, NOW));
        service.handleParkingSpotClaimUndone(new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), claimed, NOW));

        assertThat(spotEndings.bySpot.get(filled).reason()).isEqualTo("FILLED");
        assertThat(spotEndings.bySpot.get(suspended).reason()).isEqualTo("OWNER_SUSPENDED");
        assertThat(spotEndings.bySpot).doesNotContainKey(claimed);
        // Only spot cases are looked up.
        ModerationCase userCase = cases.byId.get(openSeriousCase(ModerationTargetType.USER, filled));
        assertThat(service.spotEndingsOf(List.of(userCase))).isEmpty();
    }

    private ParkingSpotRejectedByModeratorEvent rejectionEvent() {
        return outbox.events.stream()
                .filter(ParkingSpotRejectedByModeratorEvent.class::isInstance)
                .map(ParkingSpotRejectedByModeratorEvent.class::cast)
                .reduce((first, second) -> second).orElseThrow();
    }

    // --- helpers -----------------------------------------------------------

    private UUID openSeriousCase(ModerationTargetType targetType, UUID targetId) {
        UserReport report = service.createReport(new CreateReportCommand(
                UUID.randomUUID(), targetType, targetId, ModerationReason.ABUSE_REPORT, "serious"));
        return report.caseId();
    }

    private static CaseAboutUser caseAbout(List<CaseAboutUser> cases, UUID caseId) {
        return cases.stream().filter(c -> c.moderationCase().id().equals(caseId)).findFirst().orElseThrow();
    }

    // --- fakes -------------------------------------------------------------

    private static final class FakeCaseRepository implements ModerationCaseRepository {
        private final Map<UUID, ModerationCase> byId = new HashMap<>();
        private int findAllByIdCalls;

        @Override
        public ModerationCase save(ModerationCase c) {
            byId.put(c.id(), c);
            return c;
        }

        @Override
        public Optional<ModerationCase> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public List<ModerationCase> findAllById(java.util.Collection<UUID> ids) {
            findAllByIdCalls++;
            return ids.stream().map(byId::get).filter(java.util.Objects::nonNull).toList();
        }

        @Override
        public Optional<ModerationCase> findActiveByTarget(ModerationTargetType targetType, UUID targetId) {
            return byId.values().stream()
                    .filter(c -> c.targetType() == targetType && c.targetId().equals(targetId))
                    .filter(c -> c.status() == ModerationStatus.OPEN || c.status() == ModerationStatus.IN_REVIEW)
                    .findFirst();
        }

        @Override
        public boolean hasSpotDecision(UUID spotId) {
            return byId.values().stream()
                    .filter(c -> c.targetType() == ModerationTargetType.PARKING_SPOT && c.targetId().equals(spotId))
                    .anyMatch(c -> c.resolutionAction() == ModerationAction.APPROVE
                            || c.resolutionAction() == ModerationAction.REJECT
                            || c.resolutionAction() == ModerationAction.MARK_RISKY);
        }

        @Override
        public List<ModerationCase> findRecent(int page, int size) {
            return new ArrayList<>(byId.values());
        }

        @Override
        public List<ModerationCase> findByStatus(ModerationStatus status, int page, int size) {
            return findByStatus(status);
        }

        @Override
        public List<ModerationCase> findByStatus(ModerationStatus status) {
            return byId.values().stream().filter(c -> c.status() == status).toList();
        }

        @Override
        public List<ModerationCase> findDecisionsAbout(UUID userId) {
            return byId.values().stream()
                    .filter(c -> (c.targetType() == ModerationTargetType.USER && c.targetId().equals(userId))
                            || (c.targetType() == ModerationTargetType.PARKING_SPOT
                                && userId.equals(c.ownerUserId()) && c.resolutionAction() != null
                                && c.resolutionAction().isSpotRejection()))
                    .filter(c -> c.status() == ModerationStatus.RESOLVED)
                    .limit(CASES_ABOUT_USER_LIMIT)
                    .toList();
        }

        @Override
        public Optional<ModerationCase> findLatestAccountStatusDecision(UUID userId) {
            return byId.values().stream()
                    .filter(c -> c.targetType() == ModerationTargetType.USER && c.targetId().equals(userId))
                    .filter(c -> c.status() == ModerationStatus.RESOLVED)
                    .filter(c -> c.resolutionAction() == ModerationAction.SUSPEND_USER
                            || c.resolutionAction() == ModerationAction.RESTORE_USER)
                    .max(java.util.Comparator.comparing(ModerationCase::resolvedAt).thenComparing(ModerationCase::id));
        }
    }

    private static final class FakeSpotEndings implements SpotEndingRepository {
        private final Map<UUID, SpotEnding> bySpot = new HashMap<>();

        @Override
        public void record(UUID parkingSpotId, String reason, Instant endedAt, Instant recordedAt) {
            bySpot.putIfAbsent(parkingSpotId, new SpotEnding(parkingSpotId, reason, endedAt));
        }

        @Override
        public void forgetClaim(UUID parkingSpotId) {
            bySpot.computeIfPresent(parkingSpotId, (spot, ending) -> "CLAIMED".equals(ending.reason()) ? null : ending);
        }

        @Override
        public Map<UUID, SpotEnding> findBySpotIds(java.util.Collection<UUID> parkingSpotIds) {
            Map<UUID, SpotEnding> found = new HashMap<>();
            parkingSpotIds.forEach(spot -> { if (bySpot.containsKey(spot)) found.put(spot, bySpot.get(spot)); });
            return found;
        }
    }

    private static final class FakeReportRepository implements UserReportRepository {
        private final Map<UUID, UserReport> byId = new HashMap<>();
        private final List<UUID> lockedReporters = new ArrayList<>();

        @Override
        public UserReport save(UserReport report) {
            byId.put(report.id(), report);
            return report;
        }

        @Override
        public void lockReporter(UUID reporterUserId) {
            lockedReporters.add(reporterUserId);
        }

        @Override
        public Optional<Instant> findNthNewestReportTimeSince(UUID reporterUserId, Instant since, int n) {
            return byId.values().stream()
                    .filter(r -> r.reporterUserId().equals(reporterUserId) && r.createdAt().isAfter(since))
                    .map(UserReport::createdAt)
                    .sorted(java.util.Comparator.reverseOrder())
                    .skip(n - 1L)
                    .findFirst();
        }

        @Override
        public boolean existsByReporterAndTargetAndReason(UUID reporterUserId, ModerationTargetType targetType,
                                                          UUID targetId, ModerationReason reason) {
            return byId.values().stream().anyMatch(r -> r.reporterUserId().equals(reporterUserId)
                    && r.targetType() == targetType && r.targetId().equals(targetId) && r.reason() == reason);
        }

        @Override
        public boolean existsByReporterAndCaseId(UUID reporterUserId, UUID caseId) {
            return byId.values().stream()
                    .anyMatch(r -> r.reporterUserId().equals(reporterUserId) && caseId.equals(r.caseId()));
        }

        @Override
        public List<UserReport> findByReporterUserId(UUID reporterUserId) {
            return byId.values().stream().filter(r -> r.reporterUserId().equals(reporterUserId)).toList();
        }

        @Override
        public boolean existsByCaseId(UUID caseId) {
            return byId.values().stream().anyMatch(r -> caseId.equals(r.caseId()));
        }

        @Override
        public List<UserReport> findByCaseId(UUID caseId, int page, int size) {
            return byId.values().stream().filter(r -> caseId.equals(r.caseId())).toList();
        }

        /** Spot ownership is the adapter's SQL (ConcurrentReportsPostgresIT); only the account rule here. */
        @Override
        public List<Listed> findRecent(boolean withoutCaseOnly, UUID viewerId, boolean hideAboutViewerAccount,
                                       int page, int size) {
            return byId.values().stream()
                    .filter(r -> !withoutCaseOnly || r.caseId() == null)
                    .filter(r -> !hideAboutViewerAccount
                            || !(r.targetType() == ModerationTargetType.USER && r.targetId().equals(viewerId)))
                    .map(r -> new Listed(r, r.targetType() != ModerationTargetType.USER))
                    .toList();
        }
    }

    private static final class FakeAppealRepository implements AppealRepository {
        private final Map<UUID, Appeal> byId = new HashMap<>();

        @Override
        public Appeal save(Appeal appeal) {
            byId.put(appeal.id(), appeal);
            return appeal;
        }

        @Override
        public Optional<Appeal> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public boolean existsByCaseIdAndAppealUserId(UUID caseId, UUID appealUserId) {
            return byId.values().stream()
                    .anyMatch(a -> a.caseId().equals(caseId) && a.appealUserId().equals(appealUserId));
        }

        @Override
        public List<Appeal> findRecent(int page, int size) {
            return new ArrayList<>(byId.values());
        }

        /** The last status-filtered page asked for: status, page, size. */
        private List<Object> lastByStatus = List.of();

        @Override
        public List<Appeal> findByStatus(AppealStatus status, int page, int size) {
            lastByStatus = List.of(status, page, size);
            return byId.values().stream().filter(a -> a.status() == status).toList();
        }

        @Override
        public List<Appeal> findByAppealUserIdAndCaseIdIn(UUID appealUserId, java.util.Collection<UUID> caseIds) {
            return byId.values().stream()
                    .filter(a -> a.appealUserId().equals(appealUserId) && caseIds.contains(a.caseId()))
                    .toList();
        }
    }

    private static final class FakeViolationRepository implements UserViolationRepository {
        private final List<UserViolation> saved = new ArrayList<>();

        @Override
        public UserViolation save(UserViolation violation) {
            saved.add(violation);
            return violation;
        }
    }

    private static final class FakeDecisionRepository implements ModerationDecisionRepository {
        private final List<ModerationDecision> saved = new ArrayList<>();

        @Override
        public ModerationDecision save(ModerationDecision decision) {
            saved.add(decision);
            return decision;
        }

        @Override
        public Map<UUID, UUID> findDeciders(java.util.Collection<UUID> caseIds) {
            Map<UUID, UUID> deciders = new HashMap<>();
            saved.stream()
                    .filter(d -> caseIds.contains(d.caseId()))
                    .sorted(java.util.Comparator.comparing(ModerationDecision::createdAt))
                    .forEach(d -> deciders.put(d.caseId(), d.moderatorId()));
            return deciders;
        }
    }

    private static final class FakeInbox implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class FakeMediaSpotLinks implements MediaSpotLinkRepository {
        private final Map<UUID, UUID> spotByMedia = new HashMap<>();

        @Override
        public void link(UUID mediaId, UUID parkingSpotId, Instant linkedAt) {
            spotByMedia.putIfAbsent(mediaId, parkingSpotId);
        }

        @Override
        public Optional<UUID> findSpotOf(UUID mediaId) {
            return Optional.ofNullable(spotByMedia.get(mediaId));
        }

        @Override
        public List<UUID> findMediaOf(UUID parkingSpotId) {
            return spotByMedia.entrySet().stream().filter(link -> link.getValue().equals(parkingSpotId))
                    .map(Map.Entry::getKey).toList();
        }
    }

    private static final class FakeSpotReviewFailures implements SpotReviewFailureRepository {
        private final Map<UUID, String> reasonBySpot = new HashMap<>();
        private final FakeCaseRepository cases;

        FakeSpotReviewFailures(FakeCaseRepository cases) {
            this.cases = cases;
        }

        @Override
        public void record(UUID parkingSpotId, String reason, Instant failedAt, Instant recordedAt) {
            reasonBySpot.putIfAbsent(parkingSpotId, reason);
        }

        @Override
        public boolean hasFailed(UUID parkingSpotId) {
            return reasonBySpot.containsKey(parkingSpotId);
        }

        @Override
        public Optional<String> findReason(UUID parkingSpotId) {
            return Optional.ofNullable(reasonBySpot.get(parkingSpotId));
        }

        @Override
        public Map<UUID, String> findReasons(java.util.Collection<UUID> parkingSpotIds) {
            Map<UUID, String> found = new HashMap<>();
            parkingSpotIds.stream().filter(reasonBySpot::containsKey)
                    .forEach(spot -> found.put(spot, reasonBySpot.get(spot)));
            return found;
        }

        @Override
        public List<UUID> findFailedSpotsWithAnOpenCase(int limit) {
            return reasonBySpot.keySet().stream()
                    .filter(spot -> cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).isPresent())
                    .sorted()
                    .limit(limit)
                    .toList();
        }
    }

    /** Records which spots were locked, in order; the real lock is pinned by SpotReviewFailurePostgresIT. */
    private static final class FakeSpotLocks implements SpotModerationLock {
        private final List<UUID> locked = new ArrayList<>();
        /** Runs once, inside the next lock call: what another transaction committed meanwhile. */
        private Runnable whileWaiting;

        @Override
        public void lock(UUID parkingSpotId) {
            lock(parkingSpotId, null);
        }

        @Override
        public void lock(UUID parkingSpotId, Instant createdAtIfNew) {
            locked.add(parkingSpotId);
            Runnable meanwhile = whileWaiting;
            whileWaiting = null;
            if (meanwhile != null) {
                meanwhile.run();
            }
        }
    }

    private static final class FakeOutbox implements OutboxEventAppender {
        private final List<ModerationEvent> events = new ArrayList<>();

        @Override
        public void append(ModerationEvent event) {
            events.add(event);
        }
    }

    /**
     * parking-service's answer to "did this user submit this spot?". Nobody submitted a spot it
     * was not told about; {@code unavailable} makes every check fail closed.
     */
    private static final class FakeSpotSubmitters implements SpotSubmitterCheck {
        private final Map<UUID, UUID> submitterBySpot = new HashMap<>();
        private final List<UUID> askedAbout = new ArrayList<>();
        private boolean unavailable;
        /** Runs while parking-service "answers": another transaction committing meanwhile. */
        private Consumer<UUID> whileAnswering = spotId -> { };

        /** Spots parking-service answers 404 SPOT_NOT_FOUND for; every other spot exists. */
        private final Set<UUID> unknownSpots = new HashSet<>();

        @Override
        public Answer check(UUID spotId, UUID userId) {
            askedAbout.add(spotId);
            whileAnswering.accept(spotId);
            if (unavailable) {
                throw new ModerationException(ModerationErrorCode.PARKING_UNAVAILABLE, "parking-service is down");
            }
            if (unknownSpots.contains(spotId)) {
                return Answer.UNKNOWN_SPOT;
            }
            return userId.equals(submitterBySpot.get(spotId)) ? Answer.SUBMITTED : Answer.NOT_SUBMITTED;
        }
    }
}
