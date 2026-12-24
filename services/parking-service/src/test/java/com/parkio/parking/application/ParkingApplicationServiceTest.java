package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.parkio.parking.application.command.CreateSpotCommand;
import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import com.parkio.parking.application.port.MediaAccessPort;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.application.port.ModerationMetricsPort;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.application.port.ExposureShadowObserverPort;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ParkingSpotSearchLogRepository;
import com.parkio.parking.application.port.ParkingSpotStatusHistoryRepository;
import com.parkio.parking.application.port.ParkingSpotVerificationRepository;
import com.parkio.parking.application.port.ParkingSpotViewLogRepository;
import com.parkio.parking.application.result.AiValidationApplyOutcome;
import com.parkio.parking.application.result.SpotMediaAccess;
import com.parkio.parking.application.result.SpotReviewQueueItem;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.CommunityWarning;
import com.parkio.parking.domain.event.ParkingSpotClaimUndoneEvent;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionCompletionReason;
import com.parkio.parking.domain.ParkingSessionStatus;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotSearchLog;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.ParkingSpotStatusHistory;
import com.parkio.parking.domain.ParkingSpotVerification;
import com.parkio.parking.domain.ParkingSpotViewLog;
import com.parkio.parking.domain.ParkingSource;
import com.parkio.parking.domain.RejectionReasonCode;
import com.parkio.parking.domain.SpotEndReason;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.VerificationResult;
import com.parkio.parking.domain.event.ParkingEvent;
import com.parkio.parking.domain.event.ParkingSpotActivatedEvent;
import com.parkio.parking.domain.event.ParkingSpotClaimedEvent;
import com.parkio.parking.domain.event.ParkingSpotCreatedEvent;
import com.parkio.parking.domain.event.ParkingSpotExpiredEvent;
import com.parkio.parking.domain.event.ParkingSpotMarkedFilledEvent;
import com.parkio.parking.domain.event.ParkingSpotModerationRetryRequestedEvent;
import com.parkio.parking.domain.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.domain.event.ParkingSpotVerifiedEvent;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Behavioural unit tests for {@link ParkingApplicationService} using in-memory fake
 * ports — no Spring context, no database, no PostGIS.
 */
class ParkingApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    private static final Duration TTL = Duration.ofMinutes(10);
    private static final Duration VALIDATION_TIMEOUT = Duration.ofMinutes(2);
    private static final Duration REVIEW_TIMEOUT = Duration.ofMinutes(15);
    private static final Duration MAX_PUBLISHABLE_AGE = Duration.ofMinutes(30);
    private static final int MAX_VALIDATION_ATTEMPTS = 3;
    private static final ModerationPolicy POLICY = new ModerationPolicy(
            TTL, VALIDATION_TIMEOUT, Duration.ofMinutes(1), MAX_VALIDATION_ATTEMPTS,
            REVIEW_TIMEOUT, MAX_PUBLISHABLE_AGE);

    private FakeParkingSpotRepository spots;
    private FakeVerificationRepository verifications;
    private FakeStatusHistoryRepository statusHistory;
    private FakeViewLogRepository viewLogs;
    private FakeSearchLogRepository searchLogs;
    private FakeOutboxEventAppender outbox;
    private FakeMediaAccessPort mediaAccess;
    private FakeMediaReadinessPort mediaReadiness;
    private ParkingSessionService parkingSessions;
    private MutableClock clock;
    private RecordingModerationMetrics moderationMetrics;
    private RecordingOutcomeTriggerPort outcomeTriggers;
    private PlatformTransactionManager transactionManager;
    /** Users the owner fence treats as erased; empty unless a test adds one. */
    private final Set<UUID> erasedUsers = new java.util.HashSet<>();
    /** Parking records the mocked session service started for claims, by id. */
    private final Map<UUID, ParkingSession> claimRecords = new java.util.LinkedHashMap<>();
    private SpotRuleSettings rules;
    private ParkingApplicationService service;

    @BeforeEach
    void setUp() {
        spots = new FakeParkingSpotRepository();
        verifications = new FakeVerificationRepository();
        statusHistory = new FakeStatusHistoryRepository();
        viewLogs = new FakeViewLogRepository();
        searchLogs = new FakeSearchLogRepository();
        outbox = new FakeOutboxEventAppender();
        mediaAccess = new FakeMediaAccessPort();
        mediaReadiness = new FakeMediaReadinessPort();
        parkingSessions = mock(ParkingSessionService.class);
        clock = new MutableClock(NOW);
        moderationMetrics = new RecordingModerationMetrics();
        outcomeTriggers = new RecordingOutcomeTriggerPort();
        transactionManager = mock(PlatformTransactionManager.class);
        when(parkingSessions.startSession(any(), any(), anyDouble(), anyDouble(), any(), any()))
                .thenAnswer(invocation -> ParkingSession.start(
                        invocation.getArgument(0),
                        invocation.getArgument(1),
                        invocation.getArgument(2),
                        invocation.getArgument(3),
                        invocation.getArgument(4),
                        invocation.getArgument(5),
                        NOW));
        stubClaimRecords();
        rules = SpotRuleSettings.DEFAULTS;
        buildService();
    }

    /** Rebuilds the service under test with {@link #rules}. */
    private void buildService() {
        service = new ParkingApplicationService(spots, verifications, statusHistory, viewLogs, searchLogs,
                outbox, mediaAccess, mediaReadiness, new ParkingSearchSettings(1000, 10, 50000, 50),
                parkingSessions, POLICY, moderationMetrics, outcomeTriggers,
                disabledExposureShadow(), new com.parkio.parking.application.port.ParkingOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return !erasedUsers.contains(userId); }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                }, mock(AccountErasureHandler.class), rules, transactionManager, clock);
    }

    /**
     * Mirrors ParkingSessionService for claim records: a spot the user gave back is refused, a record ends
     * at the clock's instant, and leaving one inside its undo window cancels it.
     */
    private void stubClaimRecords() {
        when(parkingSessions.startCommunityClaimSession(any(), any(), anyDouble(), anyDouble(), any(), any()))
                .thenAnswer(invocation -> {
                    UUID user = invocation.getArgument(0);
                    UUID spotId = invocation.getArgument(1);
                    if (claimRecords.values().stream().anyMatch(s -> s.getUserId().equals(user)
                            && spotId.equals(s.getCommunitySpotId()) && s.getClaimUndoneAt() != null)) {
                        throw new ParkingException(ParkingErrorCode.SPOT_ALREADY_GIVEN_BACK);
                    }
                    ParkingSession session = ParkingSession.startCommunityClaim(user, spotId,
                            invocation.getArgument(2), invocation.getArgument(3),
                            invocation.getArgument(4), invocation.getArgument(5));
                    claimRecords.put(session.getId(), session);
                    return session;
                });
        when(parkingSessions.findCommunityClaim(any(), any())).thenAnswer(invocation -> {
            UUID spotId = invocation.getArgument(0);
            UUID user = invocation.getArgument(1);
            return claimRecords.values().stream()
                    .filter(s -> spotId.equals(s.getCommunitySpotId()) && s.getUserId().equals(user))
                    .reduce((first, second) -> second);
        });
        when(parkingSessions.cancelSession(any(), any())).thenAnswer(invocation -> {
            ParkingSession session = claimRecord(invocation.getArgument(0), invocation.getArgument(1));
            session.cancel(clock.instant());
            return session;
        });
        when(parkingSessions.completeSession(any(), any())).thenAnswer(invocation -> {
            ParkingSession session = claimRecord(invocation.getArgument(0), invocation.getArgument(1));
            session.complete(clock.instant(), ParkingSessionCompletionReason.MANUAL);
            return session;
        });
        when(parkingSessions.completeOrCancelUndoableClaim(any(), any())).thenAnswer(invocation -> {
            ParkingSession session = claimRecord(invocation.getArgument(0), invocation.getArgument(1));
            Instant now = clock.instant();
            if (session.isClaimUndoableAt(now)) {
                session.cancel(now);
            } else {
                session.complete(now, ParkingSessionCompletionReason.MANUAL);
            }
            return session;
        });
        when(parkingSessions.recordClaimUndone(any(), any())).thenAnswer(invocation -> {
            ParkingSession session = invocation.getArgument(0);
            session.markClaimUndone(invocation.getArgument(1));
            return session;
        });
    }

    private ParkingSession claimRecord(UUID user, UUID sessionId) {
        ParkingSession session = claimRecords.get(sessionId);
        if (session == null || !session.getUserId().equals(user)) {
            throw new ParkingException(ParkingErrorCode.PARKING_SESSION_NOT_FOUND);
        }
        if (!session.isActive()) {
            throw new ParkingException(ParkingErrorCode.PARKING_SESSION_NOT_ACTIVE);
        }
        return session;
    }

    private static ExposureShadowOrchestrator disabledExposureShadow() {
        return new ExposureShadowOrchestrator(
                new ExposureShadowSettings(false, 0, 25),
                mock(ExposureShadowApplicationService.class),
                ExposureShadowObserverPort.NOOP);
    }

    private CreateSpotCommand createCommand(UUID owner, LegalStatus legalStatus) {
        return new CreateSpotCommand(owner, UUID.randomUUID(), 41.0082, 28.9784, "Main St", "Nice spot",
                false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, legalStatus, Set.of());
    }

    /** Creates a spot then applies AI PASSED so verify/claim tests exercise ACTIVE lifecycle. */
    private ParkingSpot createPublishedSpot(UUID owner) {
        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), clock.instant());
        return spots.byId.get(spot.id());
    }

    @Test
    void createsLegalSpotAsPendingValidationAndEmitsEvent() {
        UUID owner = UUID.randomUUID();

        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));

        assertThat(spot.status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        // The advertised lifetime has not started yet — it begins at publication, not here.
        assertThat(spot.activatedAt()).isNull();
        assertThat(spot.expiresAt()).isNull();
        assertThat(spot.moderationDeadlineAt()).isEqualTo(NOW.plus(VALIDATION_TIMEOUT));
        assertThat(spots.byId).containsKey(spot.id());
        assertThat(statusHistory.all).singleElement()
                .satisfies(h -> assertThat(h.newStatus()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION));
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotCreatedEvent.class)
                .satisfies(e -> assertThat(((ParkingSpotCreatedEvent) e).status())
                        .isEqualTo(ParkingSpotStatus.PENDING_VALIDATION));
    }

    @Test
    void applyAiValidationPassedActivatesAndEmitsActivatedEvent() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        outbox.events.clear();
        statusHistory.all.clear();

        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(statusHistory.all).singleElement()
                .satisfies(h -> {
                    assertThat(h.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
                    assertThat(h.newStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
                    assertThat(h.reason()).isEqualTo("AI_PASSED");
                });
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotActivatedEvent.class);
    }

    @Test
    void applyAiValidationWarningMovesToPendingReviewWithoutActivationEvent() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        outbox.events.clear();

        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all.get(statusHistory.all.size() - 1).reason()).isEqualTo("AI_PENDING_REVIEW");
    }

    @Test
    void applyAiValidationFailedOrNotParkingRejectsSpot() {
        ParkingSpot failed = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(failed.id(), "FAILED", List.of(), UUID.randomUUID(), clock.instant());
        assertThat(spots.byId.get(failed.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);

        ParkingSpot notParking = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(notParking.id(), "PASSED", List.of("NOT_A_PARKING_SPOT"), UUID.randomUUID(), clock.instant());
        assertThat(spots.byId.get(notParking.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
    }

    @Test
    void applyAiValidationUnknownStatusIsFailClosed() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        outbox.events.clear();
        int historyBefore = statusHistory.all.size();

        service.applyAiValidationResult(spot.id(), "BOGUS", List.of(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        assertThat(statusHistory.all).hasSize(historyBefore);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void rejectsIllegalOrRiskySpotCreation() {
        UUID owner = UUID.randomUUID();

        assertThatThrownBy(() -> service.createSpot(createCommand(owner, LegalStatus.ILLEGAL_OR_RISKY)))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.ILLEGAL_SPOT_REJECTED);

        assertThat(spots.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void createSpotChecksReferencedMediaIsReady() {
        UUID owner = UUID.randomUUID();
        CreateSpotCommand command = createCommand(owner, LegalStatus.LEGAL);

        service.createSpot(command);

        assertThat(mediaReadiness.checkCount).isEqualTo(1);
        assertThat(mediaReadiness.lastMediaId).isEqualTo(command.mediaId());
        assertThat(mediaReadiness.lastOwnerUserId).isEqualTo(owner);
    }

    @Test
    void rejectsSpotCreationWhenMediaNotReady() {
        UUID owner = UUID.randomUUID();
        mediaReadiness.toThrow = new ParkingException(ParkingErrorCode.MEDIA_NOT_READY);

        assertThatThrownBy(() -> service.createSpot(createCommand(owner, LegalStatus.LEGAL)))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.MEDIA_NOT_READY);

        // Fail closed: no spot persisted, no event emitted.
        assertThat(spots.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void rejectsSpotCreationWhenMediaBelongsToAnotherUser() {
        UUID owner = UUID.randomUUID();
        mediaReadiness.toThrow = new ParkingException(ParkingErrorCode.MEDIA_NOT_READY);

        assertThatThrownBy(() -> service.createSpot(createCommand(owner, LegalStatus.LEGAL)))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.MEDIA_NOT_READY);

        assertThat(spots.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(mediaReadiness.lastOwnerUserId).isEqualTo(owner);
    }

    @Test
    void failsClosedWhenMediaServiceUnavailableDuringCreation() {
        UUID owner = UUID.randomUUID();
        mediaReadiness.toThrow = new ParkingException(ParkingErrorCode.MEDIA_ACCESS_UNAVAILABLE);

        assertThatThrownBy(() -> service.createSpot(createCommand(owner, LegalStatus.LEGAL)))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.MEDIA_ACCESS_UNAVAILABLE);

        assertThat(spots.byId).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void secondCreateFromAUsedPhotoIsRefused() {
        CreateSpotCommand command = createCommand(UUID.randomUUID(), LegalStatus.LEGAL);
        service.createSpot(command);

        assertPhotoAlreadyUsed(command);
        // The photo is taken for every account, not only for the one that used it.
        assertPhotoAlreadyUsed(new CreateSpotCommand(UUID.randomUUID(), command.mediaId(), 41.0082, 28.9784,
                "Main St", "Nice spot", false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of()));

        assertThat(spots.byId).hasSize(1);
        assertThat(statusHistory.all).hasSize(1);
        assertThat(outbox.events).hasSize(1);
    }

    @Test
    void photoOfAnEndedSpotDoesNotStartAnotherSpot() {
        UUID owner = UUID.randomUUID();
        CreateSpotCommand command = createCommand(owner, LegalStatus.LEGAL);
        ParkingSpot first = service.createSpot(command);
        service.applyAiValidationResult(first.id(), "PASSED", List.of(), UUID.randomUUID(), clock.instant());
        service.claimSpot(first.id(), UUID.randomUUID());

        assertPhotoAlreadyUsed(command);

        assertThat(spots.byId).hasSize(1);
        assertThat(spots.byId.get(first.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
    }

    /** A review that failed did not reject the photo, and the owner is invited to share again. */
    @Test
    void photoOfASpotWhoseReviewFailedMakesANewSpot() {
        CreateSpotCommand command = createCommand(UUID.randomUUID(), LegalStatus.LEGAL);
        ParkingSpot failed = service.createSpot(command);
        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE));
        service.processModerationTimeouts(10);
        assertThat(spots.byId.get(failed.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);

        ParkingSpot again = service.createSpot(command);

        assertThat(again.id()).isNotEqualTo(failed.id());
        assertThat(again.status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        // A new spot is made, so media-service is asked about the photo again.
        assertThat(mediaReadiness.checkCount).isEqualTo(2);
        // The new spot uses the photo up like any other.
        assertPhotoAlreadyUsed(command);
    }

    private void assertPhotoAlreadyUsed(CreateSpotCommand command) {
        assertThatThrownBy(() -> service.createSpot(command))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.MEDIA_ALREADY_USED);
    }

    @Test
    void ownerCanReadHiddenSpotDetail() {
        UUID owner = UUID.randomUUID();
        ParkingSpot filled = buildSpot(owner, ParkingSpotStatus.FILLED, NOW.plus(5, ChronoUnit.MINUTES),
                LegalStatus.LEGAL);
        spots.save(filled);

        ParkingSpot result = service.getSpotForViewer(filled.id(), owner, false);

        assertThat(result.id()).isEqualTo(filled.id());
        assertThat(viewLogs.all).singleElement()
                .satisfies(log -> assertThat(log.viewerUserId()).isEqualTo(owner));
    }

    @Test
    void moderatorCanReadHiddenSpotDetail() {
        UUID moderator = UUID.randomUUID();
        ParkingSpot filled = buildSpot(UUID.randomUUID(), ParkingSpotStatus.FILLED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(filled);

        ParkingSpot result = service.getSpotForViewer(filled.id(), moderator, true);

        assertThat(result.id()).isEqualTo(filled.id());
    }

    @Test
    void adminCanReadHiddenSpotDetail() {
        UUID admin = UUID.randomUUID();
        ParkingSpot rejected = buildSpot(UUID.randomUUID(), ParkingSpotStatus.REJECTED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(rejected);

        ParkingSpot result = service.getSpotForViewer(rejected.id(), admin, true);

        assertThat(result.id()).isEqualTo(rejected.id());
    }

    @Test
    void nonOwnerCanReadVisibleSpotDetail() {
        ParkingSpot visible = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(visible);

        ParkingSpot result = service.getSpotForViewer(visible.id(), UUID.randomUUID(), false);

        assertThat(result.id()).isEqualTo(visible.id());
    }

    @Test
    void nonOwnerCannotReadHiddenSpotDetail() {
        ParkingSpot suspicious = buildSpot(UUID.randomUUID(), ParkingSpotStatus.SUSPICIOUS,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(suspicious);

        assertSpotDetailNotFound(suspicious.id(), UUID.randomUUID());
        assertThat(viewLogs.all).isEmpty();
    }

    @Test
    void nonOwnerCannotReadExpiredSpotDetail() {
        ParkingSpot expired = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(expired);

        assertSpotDetailNotFound(expired.id(), UUID.randomUUID());
        assertElapsedSpotWasLeftAsItWas(expired.id());
        assertThat(viewLogs.all).isEmpty();
    }

    @Test
    void ownerReadOfAnElapsedSpotExpiresIt() {
        UUID owner = UUID.randomUUID();
        ParkingSpot elapsed = buildSpot(owner, ParkingSpotStatus.ACTIVE,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(elapsed);

        assertThat(service.getSpotForViewer(elapsed.id(), owner, false).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotExpiredEvent).hasSize(1);
    }

    /**
     * A refusal ends its transaction without a commit, so an expiry written on the way to it never
     * lasted: the path must not write one. The owner's read and the expiry job do.
     */
    private void assertElapsedSpotWasLeftAsItWas(UUID spotId) {
        assertThat(spots.byId.get(spotId).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(statusHistory.all).noneMatch(history -> history.newStatus() == ParkingSpotStatus.EXPIRED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotExpiredEvent);
    }

    @Test
    void nonOwnerCannotReadRejectedSpotDetail() {
        ParkingSpot rejected = buildSpot(UUID.randomUUID(), ParkingSpotStatus.REJECTED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(rejected);

        assertSpotDetailNotFound(rejected.id(), UUID.randomUUID());
        assertThat(viewLogs.all).isEmpty();
    }

    @Test
    void nonOwnerCannotVerifyHiddenSuspiciousSpotAsAvailable() {
        ParkingSpot suspicious = buildSpot(UUID.randomUUID(), ParkingSpotStatus.SUSPICIOUS,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(suspicious);

        assertThatThrownBy(() -> service.verifySpot(suspicious.id(), UUID.randomUUID(), VerificationResult.AVAILABLE))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
    }

    @Test
    void ownerCannotVerifyOwnSpot() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        assertThatThrownBy(() -> service.verifySpot(spot.id(), owner, VerificationResult.AVAILABLE))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.OWNER_CANNOT_VERIFY);
    }

    @Test
    void duplicateVerificationBySameUserIsRejected() {
        UUID owner = UUID.randomUUID();
        UUID verifier = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        service.verifySpot(spot.id(), verifier, VerificationResult.AVAILABLE);

        assertThatThrownBy(() -> service.verifySpot(spot.id(), verifier, VerificationResult.AVAILABLE))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.ALREADY_VERIFIED);
    }

    @Test
    void availableVerificationsVerifyAndExtendExpiration() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        ParkingSpot afterFirst = service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);
        assertThat(afterFirst.status()).isEqualTo(ParkingSpotStatus.VERIFIED);
        assertThat(afterFirst.verificationCount()).isEqualTo(1);
        assertThat(afterFirst.expiresAt()).isEqualTo(NOW.plus(15, ChronoUnit.MINUTES));

        ParkingSpot afterSecond = service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);
        assertThat(afterSecond.verificationCount()).isEqualTo(2);
        assertThat(afterSecond.expiresAt()).isEqualTo(NOW.plus(20, ChronoUnit.MINUTES));

        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotVerifiedEvent).hasSize(2);
    }

    @Test
    void illegalRiskVerificationIsSuspiciousAndEmitsNoRejectionEvent() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        outbox.events.clear();

        ParkingSpot reported =
                service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.ILLEGAL_OR_RISKY);

        assertThat(reported.status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertThat(reported.confidenceScore()).isEqualTo(0.6);
        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingSpotVerifiedEvent.class)
                .satisfies(event -> assertThat(((ParkingSpotVerifiedEvent) event).result())
                        .isEqualTo(VerificationResult.ILLEGAL_OR_RISKY));
        assertThat(outbox.events).noneMatch(event -> event.eventType().equals("ParkingSpotRejected"));
    }

    @ParameterizedTest
    @EnumSource(VerificationResult.class)
    void everyVerificationResultIsRecordedAndEnqueuesOneOutcomeTrigger(VerificationResult result) {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        outcomeTriggers.enqueued.clear();

        service.verifySpot(spot.id(), UUID.randomUUID(), result);

        assertThat(verifications.all).singleElement()
                .satisfies(verification -> assertThat(verification.result()).isEqualTo(result));
        ParkingSpotVerification verification = verifications.all.get(0);
        assertThat(outcomeTriggers.enqueued).singleElement()
                .satisfies(trigger -> {
                    assertThat(trigger.parkingSpotId()).isEqualTo(spot.id());
                    assertThat(trigger.triggerReference()).isEqualTo(verification.id());
                    assertThat(trigger.evidenceCutoffAt()).isEqualTo(verification.createdAt());
                });
    }

    @Test
    void wrongVehicleSizeVerificationAppliesTheNegativeSignalAndEnqueuesANegativeVerificationTrigger() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        outbox.events.clear();
        outcomeTriggers.enqueued.clear();

        ParkingSpot reported =
                service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);

        assertThat(reported.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(reported.confidenceScore()).isEqualTo(0.6);
        assertThat(outcomeTriggers.enqueued).singleElement()
                .extracting(OutcomeEvaluationTriggerRequest::triggerType)
                .isEqualTo(OutcomeEvaluationTrigger.NEGATIVE_VERIFICATION);
        // Like INVALID, the signal has no dedicated parking event.
        assertThat(outbox.events).isEmpty();
    }

    /** The owner is told through an event of its own. It gives the reason as a code and names no person. */
    @Test
    void aiRejectionTellsTheOwnerSideWithTheReasonCode() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        outbox.events.clear();

        service.applyAiValidationResult(spot.id(), "FAILED", List.of(), UUID.randomUUID(), clock.instant(),
                "INDOOR_SCENE", "policy-test");

        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class, event -> {
                    assertThat(event.parkingSpotId()).isEqualTo(spot.id());
                    assertThat(event.ownerUserId()).isEqualTo(owner);
                    assertThat(event.source()).isEqualTo(ParkingSpotRejectionAppliedEvent.Source.AI);
                    assertThat(event.reasonCode()).isEqualTo(RejectionReasonCode.INDOOR_SCENE);
                    assertThat(event.occurredAt()).isEqualTo(clock.instant());
                    assertThat(event.wasPublished()).isFalse();
                    assertThat(event.appliedAfterEnd()).isFalse();
                });
    }

    /** A moderator's case rejection of a spot still in review costs the owner nothing, like a queue rejection. */
    @Test
    void caseRejectionOfASpotStillInReviewSaysItWasNotPublished() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();

        service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "case");

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class, event -> {
                    assertThat(event.source()).isEqualTo(ParkingSpotRejectionAppliedEvent.Source.MODERATOR);
                    assertThat(event.wasPublished()).isFalse();
                    assertThat(event.appliedAfterEnd()).isFalse();
                });
    }

    @Test
    void reviewQueueRejectionTellsTheOwnerSide() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();

        service.rejectSpotFromReviewQueue(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class, event -> {
                    assertThat(event.parkingSpotId()).isEqualTo(spot.id());
                    assertThat(event.ownerUserId()).isEqualTo(owner);
                    assertThat(event.source()).isEqualTo(ParkingSpotRejectionAppliedEvent.Source.MODERATOR);
                    assertThat(event.reasonCode()).isEqualTo(RejectionReasonCode.MANUAL_MODERATOR_REJECTION);
                    assertThat(event.wasPublished()).isFalse();
                });
    }

    /** The spot of an erased owner belongs to nobody who could be told. */
    @Test
    void rejectionOfASpotWhoseOwnerWasErasedTellsNobody() {
        ParkingSpot spot = service.createSpot(
                createCommand(AccountErasureHandler.ERASED_USER_SENTINEL, LegalStatus.LEGAL));
        outbox.events.clear();

        service.applyAiValidationResult(spot.id(), "FAILED", List.of(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
        assertThat(outbox.events).isEmpty();
    }

    /**
     * A case decision that takes down a published spot. The legacy ParkingSpotRejected type stays
     * unused: moderation-service opens a case from it, which would loop.
     */
    @Test
    void moderatorRejectionUpdatesStatusAndHistoryAndTellsOnlyTheOwnerSide() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.ILLEGAL_OR_RISKY);
        outbox.events.clear();
        statusHistory.all.clear();

        service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REJECTED);
        assertThat(statusHistory.all).singleElement()
                .satisfies(history -> {
                    assertThat(history.previousStatus()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
                    assertThat(history.newStatus()).isEqualTo(ParkingSpotStatus.REJECTED);
                    assertThat(history.reason()).isEqualTo("MODERATOR_REJECTED");
                });
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class, event -> {
                    assertThat(event.eventType()).isEqualTo("ParkingSpotRejectionApplied");
                    assertThat(event.parkingSpotId()).isEqualTo(spot.id());
                    assertThat(event.source()).isEqualTo(ParkingSpotRejectionAppliedEvent.Source.MODERATOR);
                    assertThat(event.reasonCode()).isEqualTo(RejectionReasonCode.MANUAL_MODERATOR_REJECTION);
                    assertThat(event.wasPublished()).isTrue();
                    assertThat(event.appliedAfterEnd()).isFalse();
                });
    }

    @Test
    void filledReportsMoveSpotToSuspiciousThenFilled() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        ParkingSpot afterOne = service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);
        assertThat(afterOne.status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertThat(afterOne.filledReportCount()).isEqualTo(1);

        ParkingSpot afterTwo = service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);
        assertThat(afterTwo.status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(afterTwo.filledReportCount()).isEqualTo(2);

        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotMarkedFilledEvent).hasSize(1);
    }

    @Test
    void claimMarksSpotFilledAndEmitsEvent() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        ParkingSpot claimed = service.claimSpot(spot.id(), claimer);

        assertThat(claimed.status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotClaimedEvent).hasSize(1);
        verify(parkingSessions).startCommunityClaimSession(
                eq(claimer),
                eq(spot.id()),
                eq(spot.latitude()),
                eq(spot.longitude()),
                eq(NOW.plus(5, ChronoUnit.MINUTES)),
                eq(NOW));
    }

    @Test
    void verifiedSpotCreatesCommunitySessionFromServerOwnedFields() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);

        service.claimSpot(spot.id(), claimer);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(claimRecords.values()).singleElement().satisfies(record -> {
            assertThat(record.getParkingSource()).isEqualTo(ParkingSource.COMMUNITY);
            assertThat(record.getUserId()).isEqualTo(claimer);
            assertThat(record.getCommunitySpotId()).isEqualTo(spot.id());
        });
    }

    @Test
    void ownerCannotClaimOwnSpot() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        assertThatThrownBy(() -> service.claimSpot(spot.id(), owner))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.OWNER_CANNOT_CLAIM);
        verifyNoInteractions(parkingSessions);
    }

    @Test
    void expiredSpotDoesNotStartCommunitySession() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        clock.set(NOW.plus(11, ChronoUnit.MINUTES));

        assertThatThrownBy(() -> service.claimSpot(spot.id(), UUID.randomUUID()))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_EXPIRED);

        verifyNoInteractions(parkingSessions);
        assertElapsedSpotWasLeftAsItWas(spot.id());
    }

    @Test
    void terminalSpotDoesNotStartCommunitySession() {
        ParkingSpot filled = buildSpot(
                UUID.randomUUID(), ParkingSpotStatus.FILLED, NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(filled);

        assertThatThrownBy(() -> service.claimSpot(filled.id(), UUID.randomUUID()))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_CLAIMABLE);

        verifyNoInteractions(parkingSessions);
    }

    @Test
    void activeSessionConflictPreventsClaimPersistenceSideEffects() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        int historyBefore = statusHistory.all.size();
        int eventsBefore = outbox.events.size();
        doThrow(new ParkingException(ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS))
                .when(parkingSessions)
                .startCommunityClaimSession(eq(claimer), eq(spot.id()), anyDouble(), anyDouble(), any(), any());

        assertThatThrownBy(() -> service.claimSpot(spot.id(), claimer))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS);

        assertThat(statusHistory.all).hasSize(historyBefore);
        assertThat(outbox.events).hasSize(eventsBefore);
    }

    @Test
    void expiredSpotCannotBeVerified() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        clock.set(NOW.plus(11, ChronoUnit.MINUTES)); // past the 10-minute window

        assertThatThrownBy(() -> service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_EXPIRED);

        assertElapsedSpotWasLeftAsItWas(spot.id());
    }

    @Test
    void expiryBatchExpiresEligibleSpotsAndEmitsHistoryAndEvents() {
        Instant past = NOW.minus(1, ChronoUnit.MINUTES);
        UUID owner = UUID.randomUUID();
        ParkingSpot active = buildSpot(owner, ParkingSpotStatus.ACTIVE, past, LegalStatus.LEGAL);
        ParkingSpot verified = buildSpot(owner, ParkingSpotStatus.VERIFIED, past, LegalStatus.LEGAL);
        ParkingSpot suspicious = buildSpot(owner, ParkingSpotStatus.SUSPICIOUS, past, LegalStatus.LEGAL);
        List.of(active, verified, suspicious).forEach(spots::save);

        int expired = service.expireElapsedSpots(10, new UnexpiredSpots());

        assertThat(expired).isEqualTo(3);
        assertThat(List.of(active, verified, suspicious))
                .extracting(ParkingSpot::status)
                .containsOnly(ParkingSpotStatus.EXPIRED);
        assertThat(statusHistory.all).hasSize(3)
                .allSatisfy(history -> {
                    assertThat(history.newStatus()).isEqualTo(ParkingSpotStatus.EXPIRED);
                    assertThat(history.reason()).isEqualTo("EXPIRED");
                });
        assertThat(outbox.events).hasSize(3).hasOnlyElementsOfType(ParkingSpotExpiredEvent.class)
                .extracting(event -> ((ParkingSpotExpiredEvent) event).previousStatus())
                .containsExactlyInAnyOrder(
                        ParkingSpotStatus.ACTIVE, ParkingSpotStatus.VERIFIED, ParkingSpotStatus.SUSPICIOUS);
    }

    @Test
    void expiryBatchSkipsTerminalAndFutureSpots() {
        Instant past = NOW.minus(1, ChronoUnit.MINUTES);
        Instant future = NOW.plus(1, ChronoUnit.MINUTES);
        UUID owner = UUID.randomUUID();
        ParkingSpot expired = buildSpot(owner, ParkingSpotStatus.EXPIRED, past, LegalStatus.LEGAL);
        ParkingSpot filled = buildSpot(owner, ParkingSpotStatus.FILLED, past, LegalStatus.LEGAL);
        ParkingSpot rejected = buildSpot(owner, ParkingSpotStatus.REJECTED, past, LegalStatus.LEGAL);
        ParkingSpot active = buildSpot(owner, ParkingSpotStatus.ACTIVE, future, LegalStatus.LEGAL);
        List.of(expired, filled, rejected, active).forEach(spots::save);

        assertThat(service.expireElapsedSpots(10, new UnexpiredSpots())).isZero();
        assertThat(statusHistory.all).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    /**
     * One elapsed spot that could not be loaded used to fail the whole expiry batch, and with it
     * every later run, so no spot expired any more (#816). Each spot now runs in its own
     * transaction, as the moderation timeouts do (#812): a spot that cannot be loaded or written
     * rolls back alone, is logged at WARN with its id and counted, and the rest of the batch
     * still expires.
     */
    @Test
    void anElapsedSpotThatCannotBeExpiredRollsBackAloneAndTheRestOfTheBatchStillExpires() {
        UUID owner = UUID.randomUUID();
        // Oldest expiry first, so both broken spots come before the healthy ones in the batch.
        ParkingSpot unloadable = buildSpot(owner, ParkingSpotStatus.ACTIVE, NOW.minusSeconds(40), LegalStatus.LEGAL);
        ParkingSpot failingWrite = buildSpot(owner, ParkingSpotStatus.VERIFIED, NOW.minusSeconds(30), LegalStatus.LEGAL);
        ParkingSpot active = buildSpot(owner, ParkingSpotStatus.ACTIVE, NOW.minusSeconds(20), LegalStatus.LEGAL);
        ParkingSpot suspicious = buildSpot(owner, ParkingSpotStatus.SUSPICIOUS, NOW.minusSeconds(10), LegalStatus.LEGAL);
        List.of(unloadable, failingWrite, active, suspicious).forEach(spots::save);
        spots.unloadable.add(unloadable.id());
        spots.failingSaves.add(failingWrite.id());

        int[] expired = new int[1];
        List<ILoggingEvent> skipped = serviceLogEvents(
                () -> expired[0] = service.expireElapsedSpots(10, new UnexpiredSpots()))
                .stream()
                .filter(event -> event.getMessage().startsWith("Spot expiry skipped"))
                .toList();

        // The healthy spots still expired, with their history and events.
        assertThat(expired[0]).isEqualTo(2);
        assertThat(spots.byId.get(active.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(spots.byId.get(suspicious.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(outbox.events).extracting(ParkingEvent::aggregateId).containsExactly(active.id(), suspicious.id());
        assertThat(statusHistory.all).extracting(ParkingSpotStatusHistory::spotId)
                .containsExactly(active.id(), suspicious.id());
        // The unloadable spot was never changed.
        assertThat(spots.byId.get(unloadable.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(skipped).extracting(ILoggingEvent::getLevel).containsOnly(Level.WARN);
        assertThat(skipped).extracting(event -> event.getArgumentArray()[0])
                .containsExactly(unloadable.id(), failingWrite.id());
        assertThat(skipped).allSatisfy(event -> assertThat(event.getThrowableProxy()).isNotNull());
        assertThat(moderationMetrics.expirySkipped).isEqualTo(2);
        // One transaction selects the batch, then one per spot: two commit, two roll back.
        verify(transactionManager, times(5)).getTransaction(any());
        verify(transactionManager, times(3)).commit(any());
        verify(transactionManager, times(2)).rollback(any());
    }

    /** It is in every batch of every run, twice a minute or more. The metric counts each time. */
    @Test
    void aSpotThatCanNeverBeExpiredIsWarnedOfOnceARunAndWithItsStackTraceOnce() {
        ParkingSpot broken = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, NOW.minusSeconds(40),
                LegalStatus.LEGAL);
        spots.save(broken);
        spots.unloadable.add(broken.id());
        UnexpiredSpots unexpired = new UnexpiredSpots();

        List<ILoggingEvent> warnings = new ArrayList<>();
        for (int run = 1; run <= 3; run++) {
            unexpired.startRun();
            warnings.addAll(serviceLogEvents(() -> {
                service.expireElapsedSpots(10, unexpired);
                service.expireElapsedSpots(10, unexpired);
            }));
        }

        assertThat(warnings).hasSize(3).allSatisfy(warning -> {
            assertThat(warning.getLevel()).isEqualTo(Level.WARN);
            assertThat(warning.getFormattedMessage()).startsWith("Spot expiry skipped spotId=" + broken.id());
        });
        assertThat(warnings).extracting(warning -> warning.getThrowableProxy() != null)
                .containsExactly(true, false, false);
        assertThat(moderationMetrics.expirySkipped).isEqualTo(6);
    }

    @Test
    void aFailedExpiryBatchSelectionFailsTheRunInsteadOfSkippingSpots() {
        spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, NOW.minusSeconds(10), LegalStatus.LEGAL));
        when(transactionManager.getTransaction(any()))
                .thenThrow(new IllegalStateException("simulated database outage"));

        assertThatThrownBy(() -> service.expireElapsedSpots(10, new UnexpiredSpots()))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("simulated database outage");
        assertThat(moderationMetrics.expirySkipped).isZero();
    }

    // --- Moderation lifetime rule ----------------------------------------
    //
    // The defect these cover: `expiresAt` used to be stamped at creation and never
    // recomputed, so a spot's user-visible lifetime was consumed while it waited on
    // moderation — and an owner merely opening their own pending spot expired it.

    @Test
    void pendingSpotIsNotExpiredWhenTheOwnerOpensItLongAfterSubmission() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        outbox.events.clear();
        // Past the old ten-minute window, still within max-publishable-age, no verdict yet.
        clock.set(NOW.plus(Duration.ofMinutes(20)));

        ParkingSpot reloaded = service.getMySpot(owner, spot.id());

        assertThat(reloaded.status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotExpiredEvent);
        assertThat(moderationMetrics.expiredBeforeApproved).isZero();
    }

    @Test
    void expiryBatchIgnoresPendingSpots() {
        UUID owner = UUID.randomUUID();
        service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        ParkingSpot inReview = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        service.applyAiValidationResult(inReview.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        statusHistory.all.clear();
        outbox.events.clear();
        clock.set(NOW.plus(Duration.ofMinutes(25)));

        assertThat(service.expireElapsedSpots(10, new UnexpiredSpots())).isZero();
        assertThat(spots.byId.values()).extracting(ParkingSpot::status)
                .containsOnly(ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.PENDING_REVIEW);
        assertThat(outbox.events).isEmpty();
        assertThat(moderationMetrics.expiredBeforeApproved).isZero();
    }

    @Test
    void delayedApprovalWithinMaxPublishableAgeGrantsTheFullAdvertisedLifetime() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        Instant approvedAt = NOW.plus(Duration.ofMinutes(20));
        clock.set(approvedAt);

        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), approvedAt);

        ParkingSpot published = spots.byId.get(spot.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.activatedAt()).isEqualTo(approvedAt);
        assertThat(published.expiresAt()).isEqualTo(approvedAt.plus(TTL));
        assertThat(published.isVisibleForSearch(approvedAt)).isTrue();
    }

    @Test
    void approvalPastMaxPublishableAgeFailsAsStaleAndDoesNotPublish() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        Instant approvedAt = NOW.plus(Duration.ofMinutes(31));
        clock.set(approvedAt);
        outbox.events.clear();
        statusHistory.all.clear();

        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), approvedAt);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.activatedAt()).isNull();
        assertThat(failed.expiresAt()).isNull();
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotReviewFailedEvent.class)
                .satisfies(e -> assertThat(((ParkingSpotReviewFailedEvent) e).reason())
                        .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION));
        assertThat(moderationMetrics.failures)
                .containsExactly(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
        assertThat(moderationMetrics.failurePaths).containsExactly(ModerationMetricsPort.FailurePath.LATE_VERDICT);
    }

    @Test
    void moderatorApprovalPublishesPendingReviewSpotAndEmitsActivatedEvent() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();
        statusHistory.all.clear();
        Instant approvedAt = NOW.plus(Duration.ofMinutes(12));
        clock.set(approvedAt);

        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), approvedAt);

        ParkingSpot published = spots.byId.get(spot.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.expiresAt()).isEqualTo(approvedAt.plus(TTL));
        assertThat(statusHistory.all).singleElement().satisfies(h -> {
            assertThat(h.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
            assertThat(h.newStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
            assertThat(h.reason()).isEqualTo("MODERATOR_APPROVED");
        });
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotActivatedEvent.class);
    }

    @Test
    void moderatorApprovalPastMaxPublishableAgeFailsTheSpotAsStale() {
        // Owner decision for #808: an approval from the review queue gets no extra time. Past
        // max-publishable-age it fails the spot instead of publishing it, even when the timeout
        // job has not failed the spot yet.
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();
        statusHistory.all.clear();
        Instant approvedAt = NOW.plus(MAX_PUBLISHABLE_AGE).plus(Duration.ofMinutes(1));
        clock.set(approvedAt);

        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), approvedAt);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.activatedAt()).isNull();
        assertThat(failed.expiresAt()).isNull();
        assertThat(statusHistory.all).singleElement().satisfies(h -> {
            assertThat(h.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
            assertThat(h.newStatus()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
            assertThat(h.reason()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
        });
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotReviewFailedEvent.class)
                .satisfies(e -> assertThat(((ParkingSpotReviewFailedEvent) e).reason())
                        .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION));
    }

    @Test
    void reviewQueueApprovalPublishesTheSpotUntilJustBeforeMaxPublishableAge() {
        // The exact boundary (#808): a spot can be published strictly before
        // createdAt + max-publishable-age, the publishableUntil the queue shows.
        ParkingSpot spot = submitForReview(NOW);
        outbox.events.clear();
        Instant lastMoment = NOW.plus(MAX_PUBLISHABLE_AGE).minusMillis(1);
        clock.set(lastMoment);

        service.approveSpotFromReviewQueue(spot.id(), UUID.randomUUID(), lastMoment);

        ParkingSpot published = spots.byId.get(spot.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.activatedAt()).isEqualTo(lastMoment);
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotActivatedEvent.class);
    }

    @Test
    void reviewQueueApprovalAtExactlyMaxPublishableAgeFailsTheSpotAsStale() {
        ParkingSpot spot = submitForReview(NOW);
        outbox.events.clear();
        Instant publishableUntil = NOW.plus(MAX_PUBLISHABLE_AGE);
        clock.set(publishableUntil);

        service.approveSpotFromReviewQueue(spot.id(), UUID.randomUUID(), publishableUntil);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.activatedAt()).isNull();
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotReviewFailedEvent.class)
                .satisfies(e -> assertThat(((ParkingSpotReviewFailedEvent) e).reason())
                        .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION));
    }

    @Test
    void reviewQueueDecisionsApplyOnlyToSpotsInReview() {
        // The queue lists only spots in PENDING_REVIEW (#808). A queue decision about another spot
        // neither publishes one still waiting for the AI check nor takes down a published one;
        // those are decided through a case.
        ParkingSpot validating = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        ParkingSpot published = createPublishedSpot(UUID.randomUUID());
        ParkingSpotStatus publishedStatus = spots.byId.get(published.id()).status();
        int savesBefore = spots.saves;
        outbox.events.clear();
        statusHistory.all.clear();
        moderationMetrics.processingOutcomes.clear();

        service.approveSpotFromReviewQueue(validating.id(), UUID.randomUUID(), clock.instant());
        service.rejectSpotFromReviewQueue(published.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID());

        assertThat(spots.byId.get(validating.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        assertThat(spots.byId.get(published.id()).status()).isEqualTo(publishedStatus);
        assertThat(spots.byId.get(published.id()).rejection()).isNull();
        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
        assertThat(moderationMetrics.processingOutcomes).containsExactly(
                ParkingApplicationService.OUTCOME_NOT_IN_REVIEW,
                ParkingApplicationService.OUTCOME_NOT_IN_REVIEW);
    }

    @Test
    void reviewQueueDecisionsForAnUnknownSpotAreIgnoredInsteadOfFailing() {
        // An unknown or erased spot settles here, so the event is not retried into the
        // dead-letter topic. A decision on a case still reports the missing spot.
        UUID unknown = UUID.randomUUID();
        moderationMetrics.processingOutcomes.clear();

        service.approveSpotFromReviewQueue(unknown, UUID.randomUUID(), clock.instant());
        service.rejectSpotFromReviewQueue(unknown, UUID.randomUUID(), clock.instant(), UUID.randomUUID());

        assertThat(spots.byId).doesNotContainKey(unknown);
        assertThat(outbox.events).isEmpty();
        assertThat(moderationMetrics.processingOutcomes).containsExactly(
                ParkingApplicationService.OUTCOME_UNKNOWN_SPOT,
                ParkingApplicationService.OUTCOME_UNKNOWN_SPOT);
        assertThatThrownBy(() -> service.approveSpotByModerator(unknown, UUID.randomUUID(), clock.instant()))
                .isInstanceOf(ParkingException.class);
    }

    @Test
    void aModeratorDecisionAboutTheirOwnSpotIsIgnoredAndEarnsNoUploadReward() {
        // Owner decision for #808: a moderator may not decide on a spot they submitted.
        // moderation-service refuses the decision; this is the backstop. Publishing the spot would
        // emit ParkingSpotActivated, on which gamification-service gives the owner the upload reward.
        UUID moderator = UUID.randomUUID();
        ParkingSpot own = submitForReview(NOW, moderator);
        clock.set(NOW.plus(Duration.ofMinutes(5)));
        int savesBefore = spots.saves;
        outbox.events.clear();
        statusHistory.all.clear();
        moderationMetrics.processingOutcomes.clear();

        service.approveSpotFromReviewQueue(own.id(), UUID.randomUUID(), clock.instant(), moderator);
        service.approveSpotByModerator(own.id(), UUID.randomUUID(), clock.instant(), moderator);
        service.rejectSpotFromReviewQueue(own.id(), UUID.randomUUID(), clock.instant(), moderator);
        service.rejectSpotByModerator(own.id(), UUID.randomUUID(), clock.instant(), moderator, "Mine");

        ParkingSpot unchanged = spots.byId.get(own.id());
        assertThat(unchanged.status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        assertThat(unchanged.activatedAt()).isNull();
        assertThat(unchanged.rejection()).isNull();
        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
        assertThat(moderationMetrics.processingOutcomes).containsExactly(
                ParkingApplicationService.OUTCOME_OWN_SPOT,
                ParkingApplicationService.OUTCOME_OWN_SPOT,
                ParkingApplicationService.OUTCOME_OWN_SPOT,
                ParkingApplicationService.OUTCOME_OWN_SPOT);

        // Another moderator's approval publishes it: only that one earns the owner the reward.
        service.approveSpotFromReviewQueue(own.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID());

        assertThat(spots.byId.get(own.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotActivatedEvent.class)
                .satisfies(e -> assertThat(((ParkingSpotActivatedEvent) e).ownerUserId()).isEqualTo(moderator));
    }

    @Test
    void anApprovalStillAppliesWhenTheApprovingModeratorWasErasedSince() {
        // Only a rejection stores its moderator (rejected_by), so only a rejection from an erased
        // moderator is dropped; an approval that names its moderator for the own-spot check is not.
        ParkingSpot spot = submitForReview(NOW);
        UUID erasedModerator = UUID.randomUUID();
        erasedUsers.add(erasedModerator);
        clock.set(NOW.plus(Duration.ofMinutes(5)));
        outbox.events.clear();

        service.approveSpotFromReviewQueue(spot.id(), UUID.randomUUID(), clock.instant(), erasedModerator);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotActivatedEvent.class);
    }

    @Test
    void duplicateApprovalEventsAreIdempotentAndDoNotExtendLifetime() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        Instant approvedAt = NOW.plus(Duration.ofMinutes(1));
        clock.set(approvedAt);
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), approvedAt);
        Instant firstExpiry = spots.byId.get(spot.id()).expiresAt();
        outbox.events.clear();
        statusHistory.all.clear();

        // A redelivered verdict, and a moderator approval arriving after the fact.
        clock.set(approvedAt.plus(Duration.ofMinutes(3)));
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), clock.instant());
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant());

        assertThat(spots.byId.get(spot.id()).expiresAt()).isEqualTo(firstExpiry);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
    }

    @Test
    void staleVerdictCannotOverwriteANewerLifecycleState() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        Instant approvedAt = NOW.plus(Duration.ofMinutes(10));
        clock.set(approvedAt);
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), approvedAt);
        outbox.events.clear();
        statusHistory.all.clear();

        // An AI rejection produced *before* the approval arrives late and out of order.
        clock.set(approvedAt.plus(Duration.ofMinutes(1)));
        service.applyAiValidationResult(spot.id(), "FAILED", List.of(),
                UUID.randomUUID(), approvedAt.minus(Duration.ofMinutes(5)));

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(statusHistory.all).isEmpty();
    }

    @Test
    void overdueValidationIsRetriedThroughTheOutboxUpToTheBound() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        outbox.events.clear();

        for (int attempt = 1; attempt <= MAX_VALIDATION_ATTEMPTS; attempt++) {
            clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
            assertThat(service.processModerationTimeouts(10)).isEqualTo(1);
            assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
            assertThat(spots.byId.get(spot.id()).moderationAttempts()).isEqualTo(attempt);
        }

        assertThat(outbox.events).hasSize(MAX_VALIDATION_ATTEMPTS)
                .allSatisfy(e -> assertThat(e).isInstanceOf(ParkingSpotModerationRetryRequestedEvent.class));
        assertThat(moderationMetrics.retries).containsExactly(1, 2, 3);
    }

    @Test
    void retriedSpotThatEventuallyPassesStillGetsTheFullLifetime() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        Instant passedAt = clock.instant().plus(Duration.ofMinutes(1));
        clock.set(passedAt);
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), passedAt);

        ParkingSpot published = spots.byId.get(spot.id());
        assertThat(published.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(published.expiresAt()).isEqualTo(passedAt.plus(TTL));
    }

    @Test
    void retryExhaustionProducesTerminalReviewFailure() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        for (int attempt = 1; attempt <= MAX_VALIDATION_ATTEMPTS; attempt++) {
            clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
            service.processModerationTimeouts(10);
        }
        outbox.events.clear();
        statusHistory.all.clear();

        clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
        // The AI pipeline failed this spot: WARN, unlike an expected expiry.
        assertThat(terminalFailureLogLevels(() -> assertThat(service.processModerationTimeouts(10)).isEqualTo(1)))
                .containsExactly(Level.WARN);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.isTerminal()).isTrue();
        assertThat(statusHistory.all).singleElement().satisfies(h ->
                assertThat(h.reason()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED));
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotReviewFailedEvent.class);
        assertThat(moderationMetrics.failures)
                .containsExactly(ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED);
        assertThat(moderationMetrics.failurePaths).containsExactly(ModerationMetricsPort.FailurePath.TIMEOUT_JOB);
    }

    @Test
    void humanReviewTimeoutRecordsSlaBreachWithoutRejecting() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();
        statusHistory.all.clear();
        clock.set(NOW.plus(REVIEW_TIMEOUT).plusSeconds(1));

        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        ParkingSpot pending = spots.byId.get(spot.id());
        assertThat(pending.status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        assertThat(pending.reviewSlaBreachedAt()).isEqualTo(clock.instant());
        assertThat(pending.moderationAttempts()).isZero();
        assertThat(statusHistory.all).isEmpty();
        assertThat(outbox.events).isEmpty();
        assertThat(moderationMetrics.timeouts).containsExactly(ParkingSpotStatus.PENDING_REVIEW);
    }

    @Test
    void reviewSlaBreachedSpotCanStillBeApproved() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        clock.set(NOW.plus(REVIEW_TIMEOUT).plusSeconds(1));
        service.processModerationTimeouts(10);
        outbox.events.clear();

        Instant later = clock.instant().plusSeconds(60);
        clock.set(later);
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), later);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    // --- bookkeeping never makes an old spot look new, and the review queue (#808) --------

    /** Submits a spot at {@code at} and sends it to human review at the same instant. */
    private ParkingSpot submitForReview(Instant at) {
        return submitForReview(at, UUID.randomUUID());
    }

    /** {@link #submitForReview(Instant)} for a spot {@code owner} submitted. */
    private ParkingSpot submitForReview(Instant at, UUID owner) {
        clock.set(at);
        ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        return spots.byId.get(spot.id());
    }

    @Test
    void reviewSlaBreachKeepsTheLastUpdateTheOwnerCouldSee() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        Instant enteredReviewAt = NOW.plusSeconds(20);
        clock.set(enteredReviewAt);
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        clock.set(enteredReviewAt.plus(REVIEW_TIMEOUT).plusSeconds(1));

        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        ParkingSpot pending = spots.byId.get(spot.id());
        assertThat(pending.reviewSlaBreachedAt()).isEqualTo(clock.instant());
        assertThat(pending.updatedAt()).isEqualTo(enteredReviewAt);
        assertThat(pending.createdAt()).isEqualTo(NOW);
    }

    @Test
    void validationRetryKeepsTheLastUpdateTheOwnerCouldSee() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        clock.set(spot.moderationDeadlineAt().plusSeconds(1));

        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        ParkingSpot pending = spots.byId.get(spot.id());
        assertThat(pending.moderationAttempts()).isEqualTo(1);
        assertThat(pending.updatedAt()).isEqualTo(NOW);
    }

    @Test
    void reviewQueueListsOnlySpotsInReviewOldestFirstWithTheirRealAge() {
        ParkingSpot older = submitForReview(NOW);
        ParkingSpot newer = submitForReview(NOW.plus(Duration.ofMinutes(5)));
        ParkingSpot validating = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        ParkingSpot published = createPublishedSpot(UUID.randomUUID());
        // The older spot's review SLA breaches: bookkeeping, which must not reorder or renew it.
        clock.set(NOW.plus(REVIEW_TIMEOUT).plusSeconds(1));
        service.processModerationTimeouts(10);

        List<SpotReviewQueueItem> queue = service.listSpotsAwaitingReview(UUID.randomUUID(), true);

        assertThat(queue).extracting(item -> item.spot().id()).containsExactly(older.id(), newer.id());
        assertThat(queue.get(0).spot().createdAt()).isEqualTo(NOW);
        assertThat(queue.get(0).publishableUntil()).isEqualTo(NOW.plus(MAX_PUBLISHABLE_AGE));
        assertThat(queue.get(1).spot().createdAt()).isEqualTo(NOW.plus(Duration.ofMinutes(5)));
        assertThat(queue.get(1).publishableUntil())
                .isEqualTo(NOW.plus(Duration.ofMinutes(5)).plus(MAX_PUBLISHABLE_AGE));
        assertThat(queue).extracting(item -> item.spot().id())
                .doesNotContain(validating.id(), published.id());
    }

    @Test
    void reviewQueueLeavesOutSpotsNoDecisionCouldPublishAnyMore() {
        ParkingSpot tooOld = submitForReview(NOW);
        ParkingSpot fresh = submitForReview(NOW.plus(Duration.ofMinutes(10)));
        // At the age, before the timeout job has run: the old spot is still in review.
        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE));
        assertThat(spots.byId.get(tooOld.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);

        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true))
                .extracting(item -> item.spot().id())
                .containsExactly(fresh.id());
    }

    @Test
    void reviewQueueSaysWithTheServerClockWhetherAnApprovalStillPublishesAndHowManySecondsAreLeft() {
        ParkingSpot older = submitForReview(NOW);
        ParkingSpot fresh = submitForReview(NOW.plus(Duration.ofMinutes(10)));

        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE).minusMillis(1_500));
        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true))
                .extracting(item -> item.spot().id(), SpotReviewQueueItem::approvalTooLate,
                        SpotReviewQueueItem::reviewSecondsLeft)
                .containsExactly(tuple(older.id(), false, 1L), tuple(fresh.id(), false, 601L));

        // Whole seconds, rounded down: a countdown from them never outlasts the deadline.
        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE).minusMillis(1));
        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true))
                .extracting(item -> item.spot().id(), SpotReviewQueueItem::approvalTooLate,
                        SpotReviewQueueItem::reviewSecondsLeft)
                .containsExactly(tuple(older.id(), false, 0L), tuple(fresh.id(), false, 600L));

        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE));
        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true))
                .extracting(item -> item.spot().id(), SpotReviewQueueItem::approvalTooLate,
                        SpotReviewQueueItem::reviewSecondsLeft)
                .containsExactly(tuple(fresh.id(), false, 600L));
    }

    @Test
    void anApprovalPublishesExactlyWhileTheQueueSaysItIsNotTooLate() {
        ParkingSpot lastMoment = submitForReview(NOW);
        ParkingSpot atTheAge = submitForReview(NOW);

        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE).minusMillis(1));
        SpotReviewQueueItem listed = service.listSpotsAwaitingReview(UUID.randomUUID(), true).get(0);
        assertThat(listed.approvalTooLate()).isFalse();
        service.approveSpotFromReviewQueue(lastMoment.id(), UUID.randomUUID(), clock.instant());
        assertThat(spots.byId.get(lastMoment.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);

        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE));
        SpotReviewQueueItem late = SpotReviewQueueItem.at(spots.byId.get(atTheAge.id()), POLICY, false, clock.instant());
        assertThat(late.approvalTooLate()).isTrue();
        assertThat(late.reviewSecondsLeft()).isZero();
        service.approveSpotFromReviewQueue(atTheAge.id(), UUID.randomUUID(), clock.instant());
        assertThat(spots.byId.get(atTheAge.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
    }

    @Test
    void reviewQueueMarksTheSpotsTheReadingModeratorSubmitted() {
        // #808: a moderator may not decide on their own spot, so the queue tells them which it is.
        UUID moderator = UUID.randomUUID();
        ParkingSpot someoneElses = submitForReview(NOW);
        ParkingSpot own = submitForReview(NOW.plus(Duration.ofMinutes(1)), moderator);

        assertThat(service.listSpotsAwaitingReview(moderator, true))
                .extracting(item -> item.spot().id(), SpotReviewQueueItem::submittedByRequester)
                .containsExactly(tuple(someoneElses.id(), false), tuple(own.id(), true));
        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true))
                .extracting(SpotReviewQueueItem::submittedByRequester)
                .containsExactly(false, false);
    }

    @Test
    void tellsWhetherAUserSubmittedASpotWithoutNamingTheOwner() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = submitForReview(NOW, owner);

        assertThat(service.isSpotSubmittedBy(spot.id(), owner)).isTrue();
        assertThat(service.isSpotSubmittedBy(spot.id(), UUID.randomUUID())).isFalse();
        assertThatThrownBy(() -> service.isSpotSubmittedBy(UUID.randomUUID(), owner))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
    }

    @Test
    void reviewQueueIsForModeratorsOnly() {
        submitForReview(NOW);

        assertThatThrownBy(() -> service.listSpotsAwaitingReview(UUID.randomUUID(), false))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.FORBIDDEN);
    }

    @Test
    void reviewFailedSpotCanNeverBecomeVisibleAfterwards() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        for (int attempt = 1; attempt <= MAX_VALIDATION_ATTEMPTS; attempt++) {
            clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
            service.processModerationTimeouts(10);
        }
        clock.set(spots.byId.get(spot.id()).moderationDeadlineAt().plusSeconds(1));
        service.processModerationTimeouts(10);
        outbox.events.clear();

        Instant later = clock.instant().plusSeconds(60);
        clock.set(later);
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), later);
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), later);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void moderationTimeoutJobLeavesAlreadyPublishedSpotsAlone() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "PASSED", List.of(), UUID.randomUUID(), clock.instant());
        outbox.events.clear();
        clock.set(NOW.plus(Duration.ofDays(3)));

        assertThat(service.processModerationTimeouts(10)).isZero();
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(outbox.events).isEmpty();
    }

    // --- max-publishable-age ends every pending review (owner decision 2026-12-02, #807) ---

    /**
     * A PENDING_REVIEW row as the pre-#807 SLA path left it: submitted long ago, the breach
     * recorded, and the deadline re-armed into the future on every job run.
     */
    private ParkingSpot putStuckReview(Instant createdAt, Instant deadlineAt) {
        ParkingSpot spot = new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0,
                null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, LegalStatus.LEGAL,
                Set.of(), ParkingSpotStatus.PENDING_REVIEW, 1.0, 0, 0, null, createdAt,
                deadlineAt.minus(REVIEW_TIMEOUT), 0L, null, deadlineAt, 0, createdAt.plusSeconds(10), null,
                createdAt.plus(REVIEW_TIMEOUT));
        spots.byId.put(spot.id(), spot);
        return spot;
    }

    /** Submits a spot at NOW, sends it to human review and lets the job fail it at the age. */
    private ParkingSpot failPendingReviewAtMaxAge() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE));
        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        return spots.byId.get(spot.id());
    }

    @Test
    void pendingReviewFailsAtMaxPublishableAgeButNotJustBefore() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        // The review SLA breaches first: recorded, and the window re-armed only up to the age.
        clock.set(NOW.plus(REVIEW_TIMEOUT));
        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);
        assertThat(moderationMetrics.reviewSlaBreaches).isEqualTo(1);
        assertThat(spots.byId.get(spot.id()).moderationDeadlineAt()).isEqualTo(NOW.plus(MAX_PUBLISHABLE_AGE));
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();

        clock.set(NOW.plus(MAX_PUBLISHABLE_AGE).minusMillis(1));
        assertThat(service.processModerationTimeouts(10)).isZero();
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);

        Instant atAge = NOW.plus(MAX_PUBLISHABLE_AGE);
        clock.set(atAge);
        // Nobody answered in time: an expected outcome, so INFO.
        assertThat(terminalFailureLogLevels(() -> assertThat(service.processModerationTimeouts(10)).isEqualTo(1)))
                .containsExactly(Level.INFO);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.moderationDecidedAt()).isEqualTo(atAge);
        assertThat(failed.activatedAt()).isNull();
        assertThat(failed.expiresAt()).isNull();
        assertThat(failed.isVisibleForSearch(atAge)).isFalse();
        assertThat(moderationMetrics.reviewSlaBreaches).isEqualTo(1);
        assertThat(statusHistory.all).singleElement().satisfies(h -> {
            assertThat(h.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
            assertThat(h.newStatus()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
            assertThat(h.reason()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
        });
        // The same event, outcome trigger and metric as a late approval at that age.
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotReviewFailedEvent.class, event -> {
                    assertThat(event.parkingSpotId()).isEqualTo(spot.id());
                    assertThat(event.ownerUserId()).isEqualTo(spot.ownerUserId());
                    assertThat(event.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
                    assertThat(event.reason())
                            .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
                    assertThat(event.occurredAt()).isEqualTo(atAge);
                });
        assertThat(outcomeTriggers.enqueued).singleElement().satisfies(trigger -> {
            assertThat(trigger.parkingSpotId()).isEqualTo(spot.id());
            assertThat(trigger.triggerType()).isEqualTo(OutcomeEvaluationTrigger.REVIEW_FAILURE);
        });
        assertThat(moderationMetrics.failures)
                .containsExactly(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
        assertThat(moderationMetrics.failurePaths).containsExactly(ModerationMetricsPort.FailurePath.TIMEOUT_JOB);
        assertThat(moderationMetrics.queueLatencyOutcomes).contains(ParkingSpotStatus.REVIEW_FAILED);
    }

    @Test
    void monthsOldStuckReviewFailsOnTheFirstRunAlthoughItsDeadlineIsInTheFuture() {
        ParkingSpot stuck = putStuckReview(NOW.minus(Duration.ofDays(72)), NOW.plus(Duration.ofMinutes(10)));

        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        ParkingSpot failed = spots.byId.get(stuck.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.moderationDecidedAt()).isEqualTo(NOW);
        assertThat(failed.updatedAt()).isEqualTo(NOW);
        assertThat(moderationMetrics.reviewSlaBreaches).isZero();
        assertThat(statusHistory.all).singleElement().satisfies(h ->
                assertThat(h.reason()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION));
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSpotReviewFailedEvent.class);
    }

    @Test
    void stuckReviewsFailInBoundedBatchesOldestFirstAndFreshReviewsKeepWaiting() {
        clock.set(NOW.minus(Duration.ofMinutes(5)));
        ParkingSpot fresh = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        service.applyAiValidationResult(fresh.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
        clock.set(NOW);
        outbox.events.clear();
        statusHistory.all.clear();
        List<UUID> oldestFirst = new ArrayList<>();
        for (int days : new int[] {200, 90, 30, 7, 1}) {
            oldestFirst.add(putStuckReview(NOW.minus(Duration.ofDays(days)), NOW.plus(Duration.ofMinutes(5))).id());
        }

        assertThat(service.processModerationTimeouts(2)).isEqualTo(2);
        assertThat(service.processModerationTimeouts(2)).isEqualTo(2);
        assertThat(service.processModerationTimeouts(2)).isEqualTo(1);
        // Idempotent: a further run finds nothing left to fail and emits nothing.
        assertThat(service.processModerationTimeouts(2)).isZero();

        assertThat(outbox.events).extracting(ParkingEvent::aggregateId).containsExactlyElementsOf(oldestFirst);
        assertThat(statusHistory.all).hasSize(5);
        assertThat(oldestFirst).allSatisfy(id ->
                assertThat(spots.byId.get(id).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED));
        assertThat(spots.byId.get(fresh.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
    }

    @Test
    void aSpotThatCannotBeProcessedRollsBackAloneAndTheRestOfTheBatchStillFails() {
        // Oldest first, so both broken spots come before the healthy ones in the batch.
        ParkingSpot unloadable = putStuckReview(NOW.minus(Duration.ofDays(90)), NOW.plus(Duration.ofMinutes(5)));
        ParkingSpot failingWrite = putStuckReview(NOW.minus(Duration.ofDays(60)), NOW.plus(Duration.ofMinutes(5)));
        ParkingSpot older = putStuckReview(NOW.minus(Duration.ofDays(30)), NOW.plus(Duration.ofMinutes(5)));
        ParkingSpot newer = putStuckReview(NOW.minus(Duration.ofDays(7)), NOW.plus(Duration.ofMinutes(5)));
        spots.unloadable.add(unloadable.id());
        spots.failingSaves.add(failingWrite.id());

        int[] handled = new int[1];
        List<ILoggingEvent> skipped = serviceLogEvents(() -> handled[0] = service.processModerationTimeouts(10))
                .stream()
                .filter(event -> event.getMessage().startsWith("Moderation timeout skipped"))
                .toList();

        // The healthy spots still failed as stale, with their history and events.
        assertThat(handled[0]).isEqualTo(2);
        assertThat(spots.byId.get(older.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(spots.byId.get(newer.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(outbox.events).extracting(ParkingEvent::aggregateId).containsExactly(older.id(), newer.id());
        assertThat(statusHistory.all).extracting(ParkingSpotStatusHistory::spotId)
                .containsExactly(older.id(), newer.id());
        assertThat(moderationMetrics.failures).hasSize(2);
        // The unloadable spot was never changed: it stays pending, where the overdue gauge counts it.
        assertThat(spots.byId.get(unloadable.id()).status()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
        // Each broken spot: a WARN with its id and the cause, a skip, and its own rolled-back
        // transaction (the fake store has no rollback, so the failed write shows only in what
        // it did not emit above).
        assertThat(skipped).extracting(ILoggingEvent::getLevel).containsOnly(Level.WARN);
        assertThat(skipped).extracting(event -> event.getArgumentArray()[0])
                .containsExactly(unloadable.id(), failingWrite.id());
        assertThat(skipped).allSatisfy(event -> assertThat(event.getThrowableProxy()).isNotNull());
        assertThat(moderationMetrics.timeoutsSkipped).isEqualTo(2);
        // One transaction selects the batch, then one per spot: two commit, two roll back.
        verify(transactionManager, times(5)).getTransaction(any());
        verify(transactionManager, times(3)).commit(any());
        verify(transactionManager, times(2)).rollback(any());
    }

    @Test
    void aFailedBatchSelectionFailsTheRunInsteadOfSkippingSpots() {
        putStuckReview(NOW.minus(Duration.ofDays(30)), NOW.plus(Duration.ofMinutes(5)));
        when(transactionManager.getTransaction(any()))
                .thenThrow(new IllegalStateException("simulated database outage"));

        assertThatThrownBy(() -> service.processModerationTimeouts(10))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("simulated database outage");
        assertThat(moderationMetrics.timeoutsSkipped).isZero();
    }

    @Test
    void validationStillPendingAtMaxPublishableAgeFailsAsStaleInsteadOfRetrying() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        outbox.events.clear();
        // The job did not run while the spot could still be published (for example an outage).
        clock.set(NOW.plus(Duration.ofMinutes(45)));

        assertThat(service.processModerationTimeouts(10)).isEqualTo(1);

        ParkingSpot failed = spots.byId.get(spot.id());
        assertThat(failed.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(failed.moderationAttempts()).isZero();
        assertThat(moderationMetrics.retries).isEmpty();
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSpotReviewFailedEvent.class, event -> {
                    assertThat(event.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
                    assertThat(event.reason())
                            .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
                });
    }

    @Test
    void lateModeratorDecisionsAfterTheReviewFailedAreIgnored() {
        ParkingSpot spot = failPendingReviewAtMaxAge();
        Instant failedAt = spot.moderationDecidedAt();
        int savesBefore = spots.saves;
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();
        moderationMetrics.processingOutcomes.clear();
        clock.set(failedAt.plus(Duration.ofMinutes(5)));

        // Decided before the failure but delivered after it, and decided after it.
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), failedAt.minusSeconds(30));
        service.approveSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant());
        service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "late");
        // A late decision from the review queue (#808) is settled the same way.
        service.approveSpotFromReviewQueue(spot.id(), UUID.randomUUID(), clock.instant());

        ParkingSpot unchanged = spots.byId.get(spot.id());
        assertThat(unchanged.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(unchanged.moderationDecidedAt()).isEqualTo(failedAt);
        assertThat(unchanged.activatedAt()).isNull();
        assertThat(unchanged.rejection()).isNull();
        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
        assertThat(outcomeTriggers.enqueued).isEmpty();
        assertThat(moderationMetrics.processingOutcomes).containsExactly(
                ParkingApplicationService.OUTCOME_REVIEW_ALREADY_FAILED,
                ParkingApplicationService.OUTCOME_REVIEW_ALREADY_FAILED,
                ParkingApplicationService.OUTCOME_REVIEW_ALREADY_FAILED,
                ParkingApplicationService.OUTCOME_REVIEW_ALREADY_FAILED);
    }

    @Test
    void lateAiValidationResultsAfterTheReviewFailedAreIgnored() {
        ParkingSpot spot = failPendingReviewAtMaxAge();
        Instant failedAt = spot.moderationDecidedAt();
        int savesBefore = spots.saves;
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();
        moderationMetrics.processingOutcomes.clear();
        clock.set(failedAt.plus(Duration.ofMinutes(5)));

        for (String verdict : List.of("PASSED", "WARNING", "FAILED")) {
            AiValidationApplyOutcome outcome = service.applyAiValidationResult(spot.id(), verdict, List.of(),
                    UUID.randomUUID(), clock.instant(), null, "late-policy");
            assertThat(outcome.kind()).isEqualTo(AiValidationApplyOutcome.Kind.NO_CHANGE);
            assertThat(outcome.previousStatus()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
            assertThat(outcome.resultingStatus()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        }

        ParkingSpot unchanged = spots.byId.get(spot.id());
        assertThat(unchanged.status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(unchanged.moderationDecidedAt()).isEqualTo(failedAt);
        assertThat(unchanged.activatedAt()).isNull();
        assertThat(unchanged.lastAiPolicyVersion()).isNull();
        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
        assertThat(outcomeTriggers.enqueued).isEmpty();
        assertThat(moderationMetrics.processingOutcomes)
                .hasSize(3)
                .containsOnly(ParkingApplicationService.OUTCOME_REVIEW_ALREADY_FAILED);
    }

    @Test
    void nearbySearchFiltersExpiredFilledRejectedAndIllegal() {
        double lat = 41.0;
        double lng = 29.0;
        UUID owner = UUID.randomUUID();
        Instant future = NOW.plus(5, ChronoUnit.MINUTES);
        Instant past = NOW.minus(1, ChronoUnit.MINUTES);

        ParkingSpot active = buildSpot(owner, ParkingSpotStatus.ACTIVE, future, LegalStatus.LEGAL);
        ParkingSpot verified = buildSpot(owner, ParkingSpotStatus.VERIFIED, future, LegalStatus.LEGAL);
        ParkingSpot expired = buildSpot(owner, ParkingSpotStatus.ACTIVE, past, LegalStatus.LEGAL);
        ParkingSpot filled = buildSpot(owner, ParkingSpotStatus.FILLED, future, LegalStatus.LEGAL);
        ParkingSpot rejected = buildSpot(owner, ParkingSpotStatus.REJECTED, future, LegalStatus.LEGAL);
        ParkingSpot illegal = buildSpot(owner, ParkingSpotStatus.ACTIVE, future, LegalStatus.ILLEGAL_OR_RISKY);
        List.of(active, verified, expired, filled, rejected, illegal).forEach(spots::save);

        List<ParkingSpot> results = service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), lat, lng, null, null));

        assertThat(results).extracting(ParkingSpot::id)
                .containsExactlyInAnyOrder(active.id(), verified.id());
        assertThat(searchLogs.all).singleElement()
                .satisfies(s -> assertThat(s.resultCount()).isEqualTo(2));
    }

    @Test
    void nearbySearchRejectsNonPositiveRadius() {
        assertThatThrownBy(() -> service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, 0.0, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, -5.0, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void nearbySearchRejectsRadiusAboveMax() {
        assertThatThrownBy(() -> service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, 50_001.0, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void nearbySearchRejectsInvalidLimit() {
        assertThatThrownBy(() -> service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, null, 0)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, null, 51)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void nearbySearchAcceptsInBoundsInputs() {
        // Within bounds and no spots stored → empty result, no exception.
        List<ParkingSpot> results = service.searchNearby(
                new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, 2000.0, 5));

        assertThat(results).isEmpty();
        assertThat(searchLogs.all).singleElement()
                .satisfies(s -> assertThat(s.radiusMeters()).isEqualTo(2000.0));
    }

    @Test
    void nearbySearchRejectsNonFiniteOrOutOfRangeCoordinatesWithoutSearchingOrLogging() {
        double[][] invalid = {
                {Double.NaN, 29.0}, {41.0, Double.NaN},
                {Double.POSITIVE_INFINITY, 29.0}, {41.0, Double.NEGATIVE_INFINITY},
                {90.000001, 29.0}, {-91.0, 29.0}, {41.0, 180.000001}, {41.0, -181.0}};
        for (double[] coordinates : invalid) {
            assertThatThrownBy(() -> service.searchNearby(
                    new SearchNearbyQuery(UUID.randomUUID(), coordinates[0], coordinates[1], null, null)))
                    .as("lat=%s lng=%s", coordinates[0], coordinates[1])
                    .isInstanceOf(IllegalArgumentException.class);
        }

        assertThat(searchLogs.all).isEmpty();
    }

    @Test
    void nearbySearchRejectsNonFiniteRadiusWithoutLogging() {
        for (double radius : new double[] {Double.NaN, Double.POSITIVE_INFINITY}) {
            assertThatThrownBy(() -> service.searchNearby(
                    new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, radius, null)))
                    .as("radius=%s", radius)
                    .isInstanceOf(IllegalArgumentException.class);
        }

        assertThat(searchLogs.all).isEmpty();
    }

    @Test
    void nearbySearchRepeatedNearTheSameCenterWithinFiveMinutesIsAnsweredButNotLoggedAgain() {
        // #669: a map left open refetches every 30 s; the repeats must not store a location trail.
        ParkingSpot active = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.plus(10, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(active);
        UUID user = UUID.randomUUID();

        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, null, null));
        clock.set(NOW.plusSeconds(30));
        // About 45 m north of the first center: the same area.
        List<ParkingSpot> repeat = service.searchNearby(new SearchNearbyQuery(user, 41.0004, 29.0, null, null));
        clock.set(NOW.plus(Duration.ofMinutes(4)).plusSeconds(59));
        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, null, null));

        assertThat(repeat).extracting(ParkingSpot::id).containsExactly(active.id());
        assertThat(searchLogs.all).singleElement()
                .satisfies(s -> assertThat(s.createdAt()).isEqualTo(NOW));
    }

    @Test
    void destinationLookupForRecommendationsWritesNoSearchLog() {
        ParkingSpot active = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.plus(10, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(active);

        List<ParkingSpot> results = service.searchNearby(
                SearchNearbyQuery.destinationLookup(UUID.randomUUID(), 41.0, 29.0, 1500.0, 20));

        assertThat(results).extracting(ParkingSpot::id).containsExactly(active.id());
        assertThat(searchLogs.all).isEmpty();
    }

    @Test
    void nearbySearchOfANewCenterIsLoggedWithinTheWindow() {
        UUID user = UUID.randomUUID();

        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, null, null));
        clock.set(NOW.plusSeconds(30));
        // About 220 m north: a new search area.
        service.searchNearby(new SearchNearbyQuery(user, 41.002, 29.0, null, null));

        assertThat(searchLogs.all).extracting(ParkingSpotSearchLog::latitude).containsExactly(41.0, 41.002);
    }

    @Test
    void nearbySearchOfTheSameCenterWithALargerRadiusIsLogged() {
        // #669: only a search the earlier logged one covers is a repeat; a wider search is new.
        UUID user = UUID.randomUUID();

        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, 1000.0, null));
        clock.set(NOW.plusSeconds(30));
        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, 5000.0, null));
        clock.set(NOW.plusSeconds(60));
        // Inside the 5 km search already logged: a repeat.
        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, 2000.0, null));

        assertThat(searchLogs.all).extracting(ParkingSpotSearchLog::radiusMeters)
                .containsExactly(1000.0, 5000.0);
    }

    @Test
    void nearbySearchOfTheSameCenterIsLoggedAgainOnceFiveMinutesHavePassed() {
        UUID user = UUID.randomUUID();

        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, null, null));
        clock.set(NOW.plus(Duration.ofMinutes(5)));
        service.searchNearby(new SearchNearbyQuery(user, 41.0, 29.0, null, null));

        assertThat(searchLogs.all).extracting(ParkingSpotSearchLog::createdAt)
                .containsExactly(NOW, NOW.plus(Duration.ofMinutes(5)));
    }

    @Test
    void nearbySearchOfTheSameCenterByAnotherUserIsLogged() {
        service.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, null, null));
        service.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), 41.0, 29.0, null, null));

        assertThat(searchLogs.all).hasSize(2);
    }

    @Test
    void nearbySearchAcceptsCoordinateBoundaries() {
        service.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), 90.0, 180.0, null, null));
        service.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), -90.0, -180.0, null, null));

        assertThat(searchLogs.all).hasSize(2);
    }

    // --- Spot media access URL (parking-mediated photo viewing) -----------

    @Test
    void visibleSpotReturnsSignedMediaUrlForAnyAuthenticatedUser() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        UUID viewer = UUID.randomUUID();

        SpotMediaAccess access = service.getSpotMediaAccessUrl(spot.id(), viewer);

        assertThat(access.spotId()).isEqualTo(spot.id());
        assertThat(access.mediaId()).isEqualTo(spot.mediaId());
        assertThat(access.accessUrl()).startsWith("https://signed.example/");
        assertThat(access.expiresAt()).isAfter(NOW);
        assertThat(mediaAccess.lastRequesterUserId).isEqualTo(viewer);
    }

    @Test
    void expiredSpotMediaAccessIsNotFoundForNonOwner() {
        ParkingSpot spot = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        clock.set(NOW.plus(11, ChronoUnit.MINUTES)); // past the 10-minute window

        assertMediaAccessNotFound(spot.id(), UUID.randomUUID());
    }

    @Test
    void filledAndRejectedSpotMediaAccessIsNotFoundForNonOwner() {
        UUID owner = UUID.randomUUID();
        Instant future = NOW.plus(5, ChronoUnit.MINUTES);
        ParkingSpot filled = buildSpot(owner, ParkingSpotStatus.FILLED, future, LegalStatus.LEGAL);
        ParkingSpot rejected = buildSpot(owner, ParkingSpotStatus.REJECTED, future, LegalStatus.LEGAL);
        List.of(filled, rejected).forEach(spots::save);

        assertMediaAccessNotFound(filled.id(), UUID.randomUUID());
        assertMediaAccessNotFound(rejected.id(), UUID.randomUUID());
    }

    @Test
    void illegalOrRiskySpotMediaAccessIsNotFoundForNonOwner() {
        ParkingSpot illegal = buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.ILLEGAL_OR_RISKY);
        spots.save(illegal);

        assertMediaAccessNotFound(illegal.id(), UUID.randomUUID());
    }

    @Test
    void suspiciousSpotMediaAccessIsNotFoundForNonOwner() {
        // SUSPICIOUS spots are hidden from search, so their photo stays hidden too.
        ParkingSpot suspicious = buildSpot(UUID.randomUUID(), ParkingSpotStatus.SUSPICIOUS,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(suspicious);

        assertMediaAccessNotFound(suspicious.id(), UUID.randomUUID());
    }

    @Test
    void ownerCanAccessOwnSpotMediaEvenWhenSpotIsNotVisible() {
        UUID owner = UUID.randomUUID();
        ParkingSpot expired = buildSpot(owner, ParkingSpotStatus.EXPIRED,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(expired);

        SpotMediaAccess access = service.getSpotMediaAccessUrl(expired.id(), owner);

        assertThat(access.mediaId()).isEqualTo(expired.mediaId());
        assertThat(access.accessUrl()).isNotBlank();
    }

    @Test
    void moderatorGetsThePhotoOfASpotInReviewAndOfAHiddenSpot() {
        ParkingSpot inReview = submitForReview(NOW);
        UUID moderator = UUID.randomUUID();

        SpotMediaAccess access = service.getSpotMediaAccessUrl(inReview.id(), moderator, true);

        assertThat(access.spotId()).isEqualTo(inReview.id());
        assertThat(access.mediaId()).isEqualTo(inReview.mediaId());
        assertThat(mediaAccess.lastRequesterUserId).isEqualTo(moderator);
        // Without the role the spot stays hidden, exactly as before.
        assertMediaAccessNotFound(inReview.id(), moderator);
        // A report or an appeal is about a spot that is already hidden: the photo is its evidence.
        for (ParkingSpotStatus hidden : List.of(ParkingSpotStatus.REJECTED, ParkingSpotStatus.EXPIRED,
                ParkingSpotStatus.FILLED, ParkingSpotStatus.SUSPICIOUS, ParkingSpotStatus.REVIEW_FAILED)) {
            ParkingSpot spot = buildSpot(UUID.randomUUID(), hidden, NOW.plus(5, ChronoUnit.MINUTES),
                    LegalStatus.LEGAL);
            spots.save(spot);
            assertThat(service.getSpotMediaAccessUrl(spot.id(), moderator, true).mediaId())
                    .as("photo of a %s spot", hidden)
                    .isEqualTo(spot.mediaId());
            assertMediaAccessNotFound(spot.id(), moderator);
        }
    }

    @Test
    void moderatorPhotoRequestForASpotThatKeepsNoPhotoIsNotFound() {
        // Erasing an owner closes their spots and removes the photo reference.
        ParkingSpot closed = new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), null, 41.0, 29.0, null, null,
                false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, LegalStatus.LEGAL, Set.of(),
                ParkingSpotStatus.EXPIRED, 1.0, 0, 0, NOW.minus(1, ChronoUnit.MINUTES), NOW, NOW, 0L,
                NOW, NOW.plus(Duration.ofHours(24)), 0, null, null, null);
        spots.save(closed);

        assertThatThrownBy(() -> service.getSpotMediaAccessUrl(closed.id(), UUID.randomUUID(), true))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
        assertThat(mediaAccess.requestCount).isZero();
    }

    @Test
    void unknownSpotMediaAccessIsNotFound() {
        assertMediaAccessNotFound(UUID.randomUUID(), UUID.randomUUID());
    }

    @Test
    void hiddenSpotMediaAccessNeverCallsMediaService() {
        ParkingSpot rejected = buildSpot(UUID.randomUUID(), ParkingSpotStatus.REJECTED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL);
        spots.save(rejected);

        assertMediaAccessNotFound(rejected.id(), UUID.randomUUID());
        assertThat(mediaAccess.requestCount).isZero();
    }

    private void assertMediaAccessNotFound(UUID spotId, UUID requesterUserId) {
        assertThatThrownBy(() -> service.getSpotMediaAccessUrl(spotId, requesterUserId))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
    }

    // --- One report does not remove a spot ------------------------------

    private List<ParkingSpot> searchAround() {
        return service.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), 41.0082, 28.9784, null, null));
    }

    private void assertErrorCode(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, ParkingErrorCode code) {
        assertThatThrownBy(call)
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(code);
    }

    @Test
    void oneFilledReportKeepsTheSpotListedAndClaimableWithMaybeTaken() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());

        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);

        SpotView view = service.viewSpot(spot.id(), UUID.randomUUID(), false);
        assertThat(view.spot().status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertThat(view.communityWarning()).isEqualTo(CommunityWarning.MAYBE_TAKEN);
        assertThat(searchAround()).extracting(ParkingSpot::id).containsExactly(spot.id());
        assertThat(service.claimSpot(spot.id(), UUID.randomUUID()).status()).isEqualTo(ParkingSpotStatus.FILLED);
    }

    @Test
    void oneRiskOrSizeReportKeepsTheSpotListedWithReportedRisky() {
        ParkingSpot risky = createPublishedSpot(UUID.randomUUID());
        ParkingSpot wrongSize = createPublishedSpot(UUID.randomUUID());

        service.verifySpot(risky.id(), UUID.randomUUID(), VerificationResult.ILLEGAL_OR_RISKY);
        service.verifySpot(wrongSize.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);
        service.verifySpot(wrongSize.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);

        assertThat(service.viewSpot(risky.id(), UUID.randomUUID(), false).communityWarning())
                .isEqualTo(CommunityWarning.REPORTED_RISKY);
        assertThat(searchAround()).extracting(ParkingSpot::id).containsExactly(risky.id());
        assertSpotDetailNotFound(wrongSize.id(), UUID.randomUUID());
    }

    /** One size or invalid report only lowers confidence: the spot keeps its status and shows no warning. */
    @Test
    void oneSizeOrInvalidReportShowsNoWarning() {
        ParkingSpot wrongSize = createPublishedSpot(UUID.randomUUID());
        ParkingSpot invalid = createPublishedSpot(UUID.randomUUID());

        service.verifySpot(wrongSize.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);
        service.verifySpot(invalid.id(), UUID.randomUUID(), VerificationResult.INVALID);

        for (ParkingSpot spot : List.of(wrongSize, invalid)) {
            SpotView view = service.viewSpot(spot.id(), UUID.randomUUID(), false);
            assertThat(view.spot().status()).isEqualTo(ParkingSpotStatus.ACTIVE);
            assertThat(view.communityWarning()).isNull();
        }
        assertThat(searchAround()).extracting(ParkingSpot::id)
                .containsExactlyInAnyOrder(wrongSize.id(), invalid.id());
    }

    @Test
    void twoNegativeReportsOfDifferentKindsHideTheSpotFromOthers() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertSpotDetailNotFound(spot.id(), UUID.randomUUID());
        assertThat(searchAround()).isEmpty();
        assertErrorCode(() -> service.claimSpot(spot.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_FOUND);
        assertErrorCode(() -> service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE),
                ParkingErrorCode.SPOT_NOT_FOUND);
        // The owner still sees it, without a public warning.
        assertThat(service.viewSpot(spot.id(), owner, false).spot().id()).isEqualTo(spot.id());
    }

    @Test
    void anotherDriversAvailableConfirmsTheSpotAgainAndClearsTheWarning() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);

        ParkingSpot confirmed = service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);

        assertThat(confirmed.status()).isEqualTo(ParkingSpotStatus.VERIFIED);
        assertThat(service.viewSpot(spot.id(), UUID.randomUUID(), false).communityWarning()).isNull();
    }

    @Test
    void aNegativeReportAfterAConfirmationStillCountsTheEarlierOne() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);

        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.WRONG_VEHICLE_SIZE);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertSpotDetailNotFound(spot.id(), UUID.randomUUID());
    }

    @Test
    void theKillSwitchMakesOneReportHideTheSpotAgain() {
        rules = new SpotRuleSettings(true, Duration.ofMinutes(5), true, true);
        buildService();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());

        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);

        assertSpotDetailNotFound(spot.id(), UUID.randomUUID());
        assertThat(searchAround()).isEmpty();
        assertErrorCode(() -> service.claimSpot(spot.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_FOUND);
    }

    // --- Verify and claim on spots the caller cannot see ----------------

    @Test
    void verifyAndClaimAnswerNotFoundForSpotsThatWereNeverPublicOrAreHidden() {
        ParkingSpot pending = service.createSpot(createCommand(UUID.randomUUID(), LegalStatus.LEGAL));
        ParkingSpot rejected = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.REJECTED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        ParkingSpot reviewFailed = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.REVIEW_FAILED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        ParkingSpot illegal = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.ILLEGAL_OR_RISKY));

        for (ParkingSpot spot : List.of(pending, rejected, reviewFailed, illegal)) {
            for (VerificationResult result : VerificationResult.values()) {
                assertErrorCode(() -> service.verifySpot(spot.id(), UUID.randomUUID(), result),
                        ParkingErrorCode.SPOT_NOT_FOUND);
            }
            assertErrorCode(() -> service.claimSpot(spot.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_FOUND);
        }
        verifyNoInteractions(parkingSessions);
    }

    @Test
    void endedPublicSpotsKeepTheirAnswers() {
        ParkingSpot filled = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.FILLED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        ParkingSpot expired = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.EXPIRED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        ParkingSpot elapsed = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL));

        assertErrorCode(() -> service.claimSpot(filled.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_CLAIMABLE);
        assertErrorCode(() -> service.claimSpot(expired.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_CLAIMABLE);
        assertErrorCode(() -> service.verifySpot(filled.id(), UUID.randomUUID(), VerificationResult.AVAILABLE),
                ParkingErrorCode.SPOT_NOT_VERIFIABLE);
        assertErrorCode(() -> service.verifySpot(expired.id(), UUID.randomUUID(), VerificationResult.FILLED),
                ParkingErrorCode.SPOT_NOT_VERIFIABLE);
        assertErrorCode(() -> service.claimSpot(elapsed.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_EXPIRED);
        assertErrorCode(() -> service.verifySpot(elapsed.id(), UUID.randomUUID(), VerificationResult.AVAILABLE),
                ParkingErrorCode.SPOT_EXPIRED);
    }

    // --- The claimer can reopen the spot they claimed -------------------

    @Test
    void theClaimerSeesTheTakenSpotWithTheirRecordAndOthersDoNot() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        assertThat(claim.parkingSessionId()).isNotNull();
        assertThat(claim.claimUndoableUntil()).isEqualTo(NOW.plus(5, ChronoUnit.MINUTES));

        SpotView view = service.viewSpot(spot.id(), claimer, false);

        assertThat(view.spot().status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(view.parkingSessionId()).isEqualTo(claim.parkingSessionId());
        assertThat(view.claimUndoableUntil()).isEqualTo(claim.claimUndoableUntil());
        assertThat(view.communityWarning()).isNull();
        assertSpotDetailNotFound(spot.id(), UUID.randomUUID());

        clock.set(NOW.plus(5, ChronoUnit.MINUTES));
        assertThat(service.viewSpot(spot.id(), claimer, false).claimUndoableUntil()).isNull();
    }

    @Test
    void theClaimerSeesTheTakenSpotsPhoto() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        service.claimSpotWithRecord(spot.id(), claimer);

        assertThat(service.getSpotMediaAccessUrl(spot.id(), claimer).mediaId()).isEqualTo(spot.mediaId());
        assertMediaAccessNotFound(spot.id(), UUID.randomUUID());
    }

    @Test
    void aDriverWhoTookTheirClaimBackSeesTheSpotAnotherDriverTookLikeAnyoneElse() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView undone = service.claimSpotWithRecord(spot.id(), first);
        service.cancelParkingSession(first, undone.parkingSessionId());
        SpotView taken = service.claimSpotWithRecord(spot.id(), second);

        assertSpotDetailNotFound(spot.id(), first);
        assertMediaAccessNotFound(spot.id(), first);
        assertThat(service.viewSpot(spot.id(), second, false).parkingSessionId()).isEqualTo(taken.parkingSessionId());
        assertThat(service.getSpotMediaAccessUrl(spot.id(), second).mediaId()).isEqualTo(spot.mediaId());
    }

    @Test
    void aClaimerWhoCancelledTheRecordWithoutTakingTheClaimBackNoLongerGetsTheClaimersView() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        clock.set(claim.claimUndoableUntil());
        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertSpotDetailNotFound(spot.id(), claimer);
        assertMediaAccessNotFound(spot.id(), claimer);
    }

    // --- Undo a mistaken claim -------------------------------------------

    @Test
    void cancellingInsideTheWindowReopensTheSpotWithItsOriginalExpiry() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        Instant expiresAt = spot.expiresAt();
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        clock.set(NOW.plus(4, ChronoUnit.MINUTES));
        int triggersBefore = outcomeTriggers.enqueued.size();

        ParkingSession cancelled = service.cancelParkingSession(claimer, claim.parkingSessionId());

        ParkingSpot reopened = spots.byId.get(spot.id());
        assertThat(reopened.status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(reopened.expiresAt()).isEqualTo(expiresAt);
        assertThat(cancelled.getClaimUndoneAt()).isEqualTo(NOW.plus(4, ChronoUnit.MINUTES));
        assertThat(statusHistory.all).last().satisfies(history -> {
            assertThat(history.reason()).isEqualTo("CLAIM_UNDONE");
            assertThat(history.previousStatus()).isEqualTo(ParkingSpotStatus.FILLED);
            assertThat(history.newStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
        });
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotClaimUndoneEvent).singleElement()
                .isInstanceOfSatisfying(ParkingSpotClaimUndoneEvent.class, event -> {
                    assertThat(event.spotId()).isEqualTo(spot.id());
                    assertThat(event.aggregateId()).isEqualTo(spot.id());
                    assertThat(event.ownerUserId()).isEqualTo(owner);
                    assertThat(event.claimerUserId()).isEqualTo(claimer);
                    assertThat(event.claimedAt()).isEqualTo(NOW);
                    assertThat(event.occurredAt()).isEqualTo(NOW.plus(4, ChronoUnit.MINUTES));
                });
        assertThat(searchAround()).extracting(ParkingSpot::id).containsExactly(spot.id());
        // An undo writes no outcome trigger of its own; it withdraws the claim's, by the claim's history row.
        assertThat(outcomeTriggers.enqueued).hasSize(triggersBefore);
        assertThat(outcomeTriggers.withdrawn).containsExactly(outcomeTriggers.enqueued.stream()
                .filter(trigger -> trigger.triggerType() == OutcomeEvaluationTrigger.CLAIM)
                .map(OutcomeEvaluationTriggerRequest::triggerReference)
                .toList().get(0));
    }

    @Test
    void theUndoNamesTheClaimEventsInstantEvenWhenTheClockMovesBetweenReads() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        clock.moveOnEachRead(Duration.ofMillis(3));
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);

        service.cancelParkingSession(claimer, claim.parkingSessionId());

        ParkingSpotClaimedEvent claimed = outbox.events.stream()
                .filter(e -> e instanceof ParkingSpotClaimedEvent).map(e -> (ParkingSpotClaimedEvent) e)
                .findFirst().orElseThrow();
        ParkingSpotClaimUndoneEvent undone = outbox.events.stream()
                .filter(e -> e instanceof ParkingSpotClaimUndoneEvent).map(e -> (ParkingSpotClaimUndoneEvent) e)
                .findFirst().orElseThrow();
        assertThat(undone.claimedAt()).isEqualTo(claimed.occurredAt());
        assertThat(claimRecords.get(claim.parkingSessionId()).getStartedAt()).isEqualTo(claimed.occurredAt());
    }

    @Test
    void theClaimsInstantKeepsOnlyTheMicrosecondsTheDatabaseStores() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        clock.set(NOW.plusNanos(1_000_300));
        SpotView claim = service.claimSpotWithRecord(spot.id(), UUID.randomUUID());

        ParkingSpotClaimedEvent claimed = outbox.events.stream()
                .filter(e -> e instanceof ParkingSpotClaimedEvent).map(e -> (ParkingSpotClaimedEvent) e)
                .findFirst().orElseThrow();
        assertThat(claimed.occurredAt()).isEqualTo(NOW.plusNanos(1_000_000));
        assertThat(claimRecords.get(claim.parkingSessionId()).getStartedAt()).isEqualTo(claimed.occurredAt());
        assertThat(claim.claimUndoableUntil()).isEqualTo(claimed.occurredAt().plus(5, ChronoUnit.MINUTES));
    }

    @Test
    void anUndoRestoresTheStatusBeforeTheClaimWithItsWarning() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        service.verifySpot(spot.id(), UUID.randomUUID(), VerificationResult.FILLED);
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);

        service.cancelParkingSession(claimer, claim.parkingSessionId());

        SpotView view = service.viewSpot(spot.id(), UUID.randomUUID(), false);
        assertThat(view.spot().status()).isEqualTo(ParkingSpotStatus.SUSPICIOUS);
        assertThat(view.communityWarning()).isEqualTo(CommunityWarning.MAYBE_TAKEN);
    }

    @Test
    void cancellingExactlyAtTheWindowEndKeepsTheSpotTaken() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        clock.set(claim.claimUndoableUntil());

        ParkingSession cancelled = service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(cancelled.getClaimUndoneAt()).isNull();
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotClaimUndoneEvent);
    }

    @Test
    void theWindowNeverOutlivesTheSpotAndAnEndedLifetimeKeepsItTaken() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        clock.set(NOW.plus(8, ChronoUnit.MINUTES));
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        assertThat(claim.claimUndoableUntil()).isEqualTo(spot.expiresAt());
        clock.set(spot.expiresAt().plusSeconds(1));

        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotClaimUndoneEvent);
    }

    @Test
    void aSecondCancelFailsAndTheUndoIsEmittedOnce() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertErrorCode(() -> service.cancelParkingSession(claimer, claim.parkingSessionId()),
                ParkingErrorCode.PARKING_SESSION_NOT_ACTIVE);

        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotClaimUndoneEvent).hasSize(1);
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    @Test
    void afterAnUndoOthersMayClaimTheSpotAndTheSameDriverMayNot() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView first = service.claimSpotWithRecord(spot.id(), claimer);
        service.cancelParkingSession(claimer, first.parkingSessionId());

        for (int driver = 0; driver < 2; driver++) {
            UUID other = UUID.randomUUID();
            SpotView claim = service.claimSpotWithRecord(spot.id(), other);
            assertThat(claim.claimUndoableUntil()).isNotNull();
            service.cancelParkingSession(other, claim.parkingSessionId());
        }

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotClaimUndoneEvent).hasSize(3);
        assertErrorCode(() -> service.claimSpotWithRecord(spot.id(), claimer),
                ParkingErrorCode.SPOT_ALREADY_GIVEN_BACK);
    }

    @Test
    void leavingInsideTheWindowGivesTheSpotBackAsACancelDoes() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        clock.set(claim.claimUndoableUntil().minusMillis(1));

        ParkingSession ended = service.completeParkingSession(claimer, claim.parkingSessionId());

        assertThat(ended.getStatus()).isEqualTo(ParkingSessionStatus.CANCELLED);
        assertThat(ended.getClaimUndoneAt()).isEqualTo(ended.getEndedAt());
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotClaimUndoneEvent).singleElement()
                .isInstanceOfSatisfying(ParkingSpotClaimUndoneEvent.class,
                        event -> assertThat(event.claimedAt()).isEqualTo(NOW));
        assertThat(outcomeTriggers.withdrawn).hasSize(1);
    }

    @Test
    void leavingAtTheEndOfTheWindowCompletesTheRecordAndTheSpotStaysTaken() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        clock.set(claim.claimUndoableUntil());

        ParkingSession ended = service.completeParkingSession(claimer, claim.parkingSessionId());

        assertThat(ended.getStatus()).isEqualTo(ParkingSessionStatus.COMPLETED);
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotClaimUndoneEvent);
    }

    /** The record of a claim made before the switch still names its window. */
    @Test
    void withTheUndoSwitchedOffLeavingInsideAStoredWindowCompletesTheRecord() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        rules = new SpotRuleSettings(false, Duration.ZERO, true, true);
        buildService();

        ParkingSession ended = service.completeParkingSession(claimer, claim.parkingSessionId());

        assertThat(ended.getStatus()).isEqualTo(ParkingSessionStatus.COMPLETED);
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
    }

    @Test
    void anythingRecordedOnTheSpotAfterTheClaimKeepsItTaken() {
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "fake");

        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotClaimUndoneEvent);
    }

    @Test
    void aZeroWindowTurnsTheUndoOff() {
        rules = new SpotRuleSettings(false, Duration.ZERO, true, true);
        buildService();
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());

        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);
        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(claim.claimUndoableUntil()).isNull();
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
    }

    // --- The owner withdraws a spot ----------------------------------------

    @Test
    void aWithdrawnSpotExpiresWithItsReasonAndOnlyItsOwnerAndModeratorsStillSeeIt() {
        UUID owner = UUID.randomUUID();
        UUID stranger = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        Instant listedUntil = spot.expiresAt();
        assertThat(service.viewSpot(spot.id(), stranger, false).spot().endReason()).isNull();
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();
        clock.set(NOW.plus(1, ChronoUnit.MINUTES));

        ParkingSpot withdrawn = service.withdrawSpot(spot.id(), owner);

        assertThat(withdrawn.status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(withdrawn.endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        // The time it ended, not the one it was listed until.
        assertThat(withdrawn.expiresAt()).isEqualTo(clock.instant()).isBefore(listedUntil);
        assertThat(withdrawn.updatedAt()).isEqualTo(clock.instant());
        assertThat(statusHistory.all).singleElement().satisfies(row -> {
            assertThat(row.previousStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
            assertThat(row.newStatus()).isEqualTo(ParkingSpotStatus.EXPIRED);
            assertThat(row.reason()).isEqualTo("WITHDRAWN_BY_OWNER");
        });
        assertThat(outbox.events).singleElement().isInstanceOfSatisfying(ParkingSpotExpiredEvent.class, event -> {
            assertThat(event.parkingSpotId()).isEqualTo(spot.id());
            assertThat(event.ownerUserId()).isEqualTo(owner);
            assertThat(event.status()).isEqualTo(ParkingSpotStatus.EXPIRED);
            assertThat(event.previousStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
            assertThat(event.reason()).isEqualTo("WITHDRAWN_BY_OWNER");
        });
        // Nothing for the outcome engine: the spot did not prove to be right or wrong.
        assertThat(outcomeTriggers.enqueued).isEmpty();

        assertSpotDetailNotFound(spot.id(), stranger);
        assertMediaAccessNotFound(spot.id(), stranger);
        assertThat(searchAround()).isEmpty();
        assertErrorCode(() -> service.claimSpot(spot.id(), stranger), ParkingErrorCode.SPOT_NOT_FOUND);
        assertErrorCode(() -> service.verifySpot(spot.id(), stranger, VerificationResult.AVAILABLE),
                ParkingErrorCode.SPOT_NOT_FOUND);
        assertThat(service.getMySpot(owner, spot.id()).endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        assertThat(service.getSpotForViewer(spot.id(), owner, false).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(service.getSpotForViewer(spot.id(), stranger, true).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(service.getSpotMediaAccessUrl(spot.id(), owner).mediaId()).isEqualTo(spot.mediaId());
        assertThat(service.getSpotMediaAccessUrl(spot.id(), stranger, true).mediaId()).isEqualTo(spot.mediaId());
    }

    @Test
    void aVerdictThatComesAfterTheWithdrawalChangesNothing() {
        for (boolean inReview : List.of(false, true)) {
            UUID owner = UUID.randomUUID();
            ParkingSpot spot = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
            if (inReview) {
                service.applyAiValidationResult(spot.id(), "WARNING", List.of(), UUID.randomUUID(), clock.instant());
            }
            assertThat(service.withdrawSpot(spot.id(), owner).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
            // moderation-service closes the spot's case by the status it had.
            assertThat(outbox.events).last().isInstanceOfSatisfying(ParkingSpotExpiredEvent.class, event -> {
                assertThat(event.reason()).isEqualTo("WITHDRAWN_BY_OWNER");
                assertThat(event.previousStatus()).isEqualTo(
                        inReview ? ParkingSpotStatus.PENDING_REVIEW : ParkingSpotStatus.PENDING_VALIDATION);
            });
            outbox.events.clear();
            statusHistory.all.clear();
            outcomeTriggers.enqueued.clear();
            clock.set(clock.instant().plusSeconds(30));

            for (String verdict : List.of("PASSED", "WARNING", "FAILED")) {
                assertThat(service.applyAiValidationResult(spot.id(), verdict, List.of(), UUID.randomUUID(),
                        clock.instant()).kind()).isEqualTo(AiValidationApplyOutcome.Kind.NO_CHANGE);
            }
            assertThat(service.applyAuthoritativeFullPublish(spot.id(), UUID.randomUUID(), clock.instant(), "policy")
                    .kind()).isEqualTo(AiValidationApplyOutcome.Kind.NO_CHANGE);
            service.approveSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant());
            service.approveSpotFromReviewQueue(spot.id(), UUID.randomUUID(), clock.instant());
            service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "late");

            ParkingSpot unchanged = spots.byId.get(spot.id());
            assertThat(unchanged.status()).isEqualTo(ParkingSpotStatus.EXPIRED);
            assertThat(unchanged.endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
            assertThat(unchanged.activatedAt()).isNull();
            assertThat(unchanged.expiresAt()).isNull();
            assertThat(outbox.events).isEmpty();
            assertThat(statusHistory.all).isEmpty();
            assertThat(outcomeTriggers.enqueued).isEmpty();
        }
        // The alarm is for a lifetime that ran out during the review, not for this.
        assertThat(moderationMetrics.expiredBeforeApproved).isZero();
        assertThat(service.listSpotsAwaitingReview(UUID.randomUUID(), true)).isEmpty();
    }

    @Test
    void aRepeatedWithdrawalAnswersTheSameAndIsToldOnce() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        Instant listedUntil = spot.expiresAt();
        service.withdrawSpot(spot.id(), owner);
        int savesBefore = spots.saves;
        outbox.events.clear();
        statusHistory.all.clear();
        // Also after the listing would have ended.
        clock.set(listedUntil.plusSeconds(1));

        ParkingSpot repeated = service.withdrawSpot(spot.id(), owner);

        assertThat(repeated.status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(repeated.endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        assertThat(repeated.expiresAt()).isEqualTo(NOW);
        assertThat(repeated.updatedAt()).isEqualTo(NOW);
        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
    }

    @Test
    void aSpotThatEndedOtherwiseCannotBeWithdrawn() {
        UUID owner = UUID.randomUUID();
        Instant later = NOW.plus(5, ChronoUnit.MINUTES);
        for (ParkingSpotStatus ended : List.of(
                ParkingSpotStatus.FILLED, ParkingSpotStatus.REJECTED, ParkingSpotStatus.REVIEW_FAILED)) {
            ParkingSpot spot = spots.save(buildSpot(owner, ended, later, LegalStatus.LEGAL));
            assertErrorCode(() -> service.withdrawSpot(spot.id(), owner), ParkingErrorCode.SPOT_NOT_WITHDRAWABLE);
            assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ended);
        }
        ParkingSpot expired = spots.save(buildSpot(owner, ParkingSpotStatus.EXPIRED, later, LegalStatus.LEGAL));
        ParkingSpot elapsed = spots.save(buildSpot(owner, ParkingSpotStatus.ACTIVE, NOW, LegalStatus.LEGAL));
        ParkingSpot takenLongAgo = spots.save(buildSpot(owner, ParkingSpotStatus.FILLED, NOW, LegalStatus.LEGAL));
        int savesBefore = spots.saves;

        assertErrorCode(() -> service.withdrawSpot(expired.id(), owner), ParkingErrorCode.SPOT_EXPIRED);
        assertErrorCode(() -> service.withdrawSpot(elapsed.id(), owner), ParkingErrorCode.SPOT_EXPIRED);
        assertErrorCode(() -> service.withdrawSpot(takenLongAgo.id(), owner), ParkingErrorCode.SPOT_NOT_WITHDRAWABLE);

        assertThat(spots.saves).isEqualTo(savesBefore);
        assertThat(spots.byId.values()).allMatch(spot -> spot.endReason() == null);
        assertThat(outbox.events).isEmpty();
        assertThat(statusHistory.all).isEmpty();
    }

    @Test
    void aVerifiedOrDoubtedSpotCanBeWithdrawnAsWell() {
        UUID owner = UUID.randomUUID();
        ParkingSpot verified = createPublishedSpot(owner);
        service.verifySpot(verified.id(), UUID.randomUUID(), VerificationResult.AVAILABLE);
        ParkingSpot doubted = createPublishedSpot(owner);
        service.verifySpot(doubted.id(), UUID.randomUUID(), VerificationResult.FILLED);

        for (ParkingSpot spot : List.of(verified, doubted)) {
            assertThat(service.withdrawSpot(spot.id(), owner).endReason())
                    .isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
        }
    }

    @Test
    void anotherUsersSpotAnswersAWithdrawalLikeAnUnknownOne() {
        ParkingSpot spot = createPublishedSpot(UUID.randomUUID());

        assertErrorCode(() -> service.withdrawSpot(spot.id(), UUID.randomUUID()), ParkingErrorCode.SPOT_NOT_FOUND);
        assertErrorCode(() -> service.withdrawSpot(UUID.randomUUID(), UUID.randomUUID()),
                ParkingErrorCode.SPOT_NOT_FOUND);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    @Test
    void anAccountThatIsBeingDeletedWithdrawsNothing() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        erasedUsers.add(owner);

        assertErrorCode(() -> service.withdrawSpot(spot.id(), owner), ParkingErrorCode.FORBIDDEN);

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    @Test
    void thePlaceOfAWithdrawnSpotCanBeSharedAgainWithANewPhotoOnly() {
        UUID owner = UUID.randomUUID();
        CreateSpotCommand first = createCommand(owner, LegalStatus.LEGAL);
        ParkingSpot spot = service.createSpot(first);
        service.withdrawSpot(spot.id(), owner);

        assertPhotoAlreadyUsed(first);
        ParkingSpot second = service.createSpot(createCommand(owner, LegalStatus.LEGAL));

        assertThat(second.id()).isNotEqualTo(spot.id());
        assertThat(second.status()).isEqualTo(ParkingSpotStatus.PENDING_VALIDATION);
        assertThat(second.endReason()).isNull();
    }

    /** Withdrawing a published fake does not save its owner from the moderator's decision about it. */
    @Test
    void aCaseRejectionOfAWithdrawnPublishedSpotIsStillConfirmed() {
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        service.withdrawSpot(spot.id(), owner);
        outbox.events.clear();

        service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "fake");

        assertThat(outbox.events).singleElement().isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class,
                applied -> assertThat(applied.appliedAfterEnd()).isTrue());
        assertThat(spots.byId.get(spot.id()).endReason()).isEqualTo(SpotEndReason.WITHDRAWN_BY_OWNER);
    }

    // --- Suspended owner's spots -------------------------------------------

    @Test
    void suspensionEndsTheOwnersOpenSpotsOnceWithItsReason() {
        UUID owner = UUID.randomUUID();
        ParkingSpot published = createPublishedSpot(owner);
        ParkingSpot pending = service.createSpot(createCommand(owner, LegalStatus.LEGAL));
        ParkingSpot othersSpot = createPublishedSpot(UUID.randomUUID());
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();

        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, clock.instant())).isEqualTo(2);

        assertThat(spots.byId.get(published.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(spots.byId.get(pending.id()).status()).isEqualTo(ParkingSpotStatus.REVIEW_FAILED);
        assertThat(spots.byId.get(othersSpot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(statusHistory.all).extracting(ParkingSpotStatusHistory::reason)
                .containsOnly("OWNER_SUSPENDED").hasSize(2);
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotExpiredEvent).singleElement()
                .isInstanceOfSatisfying(ParkingSpotExpiredEvent.class, e -> {
                    assertThat(e.reason()).isEqualTo("OWNER_SUSPENDED");
                    assertThat(e.previousStatus()).isEqualTo(ParkingSpotStatus.ACTIVE);
                });
        assertThat(outbox.events).filteredOn(e -> e instanceof ParkingSpotReviewFailedEvent).singleElement()
                .isInstanceOfSatisfying(ParkingSpotReviewFailedEvent.class,
                        e -> assertThat(e.reason()).isEqualTo("OWNER_SUSPENDED"));
        assertThat(outcomeTriggers.enqueued).isEmpty();

        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, clock.instant())).isZero();
        assertThat(outbox.events).hasSize(2);
    }

    @Test
    void suspensionKeepsARecentlyClaimedSpotTaken() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);
        SpotView claim = service.claimSpotWithRecord(spot.id(), claimer);

        service.endOpenSpotsOfSuspendedOwner(owner, clock.instant());
        service.cancelParkingSession(claimer, claim.parkingSessionId());

        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotClaimUndoneEvent);
    }

    @Test
    void aLateSuspensionLeavesSpotsSharedAfterIt() {
        UUID owner = UUID.randomUUID();
        Instant suspendedAt = clock.instant();
        clock.set(NOW.plus(1, ChronoUnit.MINUTES));
        ParkingSpot sharedAfterRestore = createPublishedSpot(owner);

        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, suspendedAt)).isZero();
        assertThat(spots.byId.get(sharedAfterRestore.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    @Test
    void aSuspensionWithAnUnknownTimeEndsTheOwnersOpenSpots() {
        UUID owner = UUID.randomUUID();
        ParkingSpot first = createPublishedSpot(owner);
        ParkingSpot second = createPublishedSpot(owner);

        // A re-emitted old suspension carries the epoch; a missing time arrives as null.
        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, Instant.EPOCH)).isEqualTo(2);
        ParkingSpot third = createPublishedSpot(owner);
        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, null)).isEqualTo(1);

        assertThat(List.of(first, second, third)).allSatisfy(spot ->
                assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED));
    }

    @Test
    void suspensionEndsNothingWhenTheSettingIsOff() {
        rules = new SpotRuleSettings(false, Duration.ofMinutes(5), false, true);
        buildService();
        UUID owner = UUID.randomUUID();
        ParkingSpot spot = createPublishedSpot(owner);

        assertThat(service.endOpenSpotsOfSuspendedOwner(owner, clock.instant())).isZero();
        assertThat(spots.byId.get(spot.id()).status()).isEqualTo(ParkingSpotStatus.ACTIVE);
    }

    // --- Rejection after the spot ended -------------------------------------

    @Test
    void aCaseRejectionOfAnEndedPublishedSpotIsConfirmedOnceWithoutChangingIt() {
        UUID owner = UUID.randomUUID();
        ParkingSpot filled = createPublishedSpot(owner);
        service.claimSpot(filled.id(), UUID.randomUUID());
        ParkingSpot expired = spots.save(buildSpot(owner, ParkingSpotStatus.EXPIRED,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        outbox.events.clear();
        statusHistory.all.clear();
        outcomeTriggers.enqueued.clear();

        for (ParkingSpot spot : List.of(filled, expired)) {
            service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "fake");
            service.rejectSpotByModerator(spot.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "again");
        }

        assertThat(spots.byId.get(filled.id()).status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(spots.byId.get(expired.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(spots.byId.get(expired.id()).rejection()).isNull();
        assertThat(statusHistory.all).extracting(ParkingSpotStatusHistory::reason)
                .containsExactly("MODERATOR_REJECTED_AFTER_END", "MODERATOR_REJECTED_AFTER_END");
        assertThat(statusHistory.all).allMatch(h -> h.previousStatus() == h.newStatus());
        assertThat(outbox.events).hasSize(2).allSatisfy(event ->
                assertThat(event).isInstanceOfSatisfying(ParkingSpotRejectionAppliedEvent.class, applied -> {
                    assertThat(applied.appliedAfterEnd()).isTrue();
                    assertThat(applied.wasPublished()).isTrue();
                    assertThat(applied.source()).isEqualTo(ParkingSpotRejectionAppliedEvent.Source.MODERATOR);
                    assertThat(applied.ownerUserId()).isEqualTo(owner);
                    assertThat(applied.reasonCode()).isEqualTo(RejectionReasonCode.MANUAL_MODERATOR_REJECTION);
                }));
        assertThat(outcomeTriggers.enqueued).isEmpty();
    }

    @Test
    void aSpotThatWasNeverPublishedGetsNoConfirmationAfterItEnded() {
        ParkingSpot neverPublished = spots.save(new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), 41.0, 29.0, null, null, false, Set.of(VehicleType.SEDAN),
                ParkingContext.STREET_PARKING, LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.EXPIRED, 1.0, 0, 0,
                NOW.minus(1, ChronoUnit.MINUTES), NOW, NOW, 0L, null, NOW.plus(Duration.ofHours(24)), 0,
                null, null, null));

        service.rejectSpotByModerator(neverPublished.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "x");

        assertThat(outbox.events).noneMatch(e -> e instanceof ParkingSpotRejectionAppliedEvent);
        assertThat(statusHistory.all).noneMatch(h -> "MODERATOR_REJECTED_AFTER_END".equals(h.reason()));
    }

    @Test
    void theAfterEndConfirmationCanBeTurnedOff() {
        rules = new SpotRuleSettings(false, Duration.ofMinutes(5), true, false);
        buildService();
        ParkingSpot expired = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.EXPIRED,
                NOW.minus(1, ChronoUnit.MINUTES), LegalStatus.LEGAL));

        service.rejectSpotByModerator(expired.id(), UUID.randomUUID(), clock.instant(), UUID.randomUUID(), "x");

        assertThat(outbox.events).isEmpty();
        assertThat(spots.byId.get(expired.id()).status()).isEqualTo(ParkingSpotStatus.EXPIRED);
    }

    // --- Photo usage ---------------------------------------------------------

    @Test
    void mediaUsageListsPhotosOfSpotsWhoseReviewDidNotFail() {
        ParkingSpot active = createPublishedSpot(UUID.randomUUID());
        ParkingSpot failed = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.REVIEW_FAILED,
                NOW.plus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        ParkingSpot expired = spots.save(buildSpot(UUID.randomUUID(), ParkingSpotStatus.EXPIRED,
                NOW.minus(5, ChronoUnit.MINUTES), LegalStatus.LEGAL));
        UUID unknown = UUID.randomUUID();

        assertThat(service.findMediaIdsInUse(List.of(active.mediaId(), failed.mediaId(), expired.mediaId(), unknown)))
                .containsExactlyInAnyOrder(active.mediaId(), expired.mediaId());
        assertThatThrownBy(() -> service.findMediaIdsInUse(
                java.util.stream.Stream.generate(UUID::randomUUID).limit(201).toList()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private void assertSpotDetailNotFound(UUID spotId, UUID viewerUserId) {
        assertThatThrownBy(() -> service.getSpotForViewer(spotId, viewerUserId, false))
                .isInstanceOf(ParkingException.class)
                .extracting(e -> ((ParkingException) e).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND);
    }

    private ParkingSpot buildSpot(UUID owner, ParkingSpotStatus status, Instant expiresAt, LegalStatus legalStatus) {
        return new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(), 41.0, 29.0, null, null, false,
                Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, legalStatus, Set.of(),
                status, 1.0, 0, 0, expiresAt, NOW, NOW, 0L,
                status.isPendingModeration() ? null : NOW, NOW.plus(Duration.ofHours(24)), 0, null, null, null);
    }

    // --- Fakes -----------------------------------------------------------

    /** What {@code action} logs through the service's logger at INFO and above. */
    private static List<ILoggingEvent> serviceLogEvents(Runnable action) {
        Logger logger = (Logger) LoggerFactory.getLogger(ParkingApplicationService.class);
        Level previous = logger.getLevel();
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        logger.setLevel(Level.INFO);
        try {
            action.run();
        } finally {
            logger.detachAppender(appender);
            logger.setLevel(previous);
        }
        return List.copyOf(appender.list);
    }

    /** Levels of the "Moderation failed terminally" lines that {@code action} logs. */
    private static List<Level> terminalFailureLogLevels(Runnable action) {
        return serviceLogEvents(action).stream()
                .filter(event -> event.getMessage().startsWith("Moderation failed terminally"))
                .map(ILoggingEvent::getLevel)
                .toList();
    }

    /** Captures the moderation observability signals so tests can assert on them. */
    private static final class RecordingModerationMetrics implements ModerationMetricsPort {
        private final List<ParkingSpotStatus> queueLatencyOutcomes = new ArrayList<>();
        private final List<Integer> retries = new ArrayList<>();
        private final List<ParkingSpotStatus> timeouts = new ArrayList<>();
        private final List<String> failures = new ArrayList<>();
        private final List<ModerationMetricsPort.FailurePath> failurePaths = new ArrayList<>();
        private final List<String> processingOutcomes = new ArrayList<>();
        private int reviewSlaBreaches;
        private int expiredBeforeApproved;
        private int timeoutsSkipped;
        private int expirySkipped;

        @Override
        public void recordExpirySkipped() {
            expirySkipped++;
        }

        @Override
        public void recordQueueLatency(Duration latency, ParkingSpotStatus outcome) {
            queueLatencyOutcomes.add(outcome);
        }

        @Override
        public void recordProcessingDuration(Duration duration, String outcome) {
            processingOutcomes.add(outcome);
        }

        @Override
        public void recordRetry(int attempt) {
            retries.add(attempt);
        }

        @Override
        public void recordTimeout(ParkingSpotStatus pendingStatus) {
            timeouts.add(pendingStatus);
        }

        @Override
        public void recordTimeoutSkipped() {
            timeoutsSkipped++;
        }

        @Override
        public void recordModerationFailure(String reason, ModerationMetricsPort.FailurePath path) {
            failures.add(reason);
            failurePaths.add(path);
        }

        @Override
        public void recordReviewSlaBreach(Duration queueLatencyBeforeBreach) {
            reviewSlaBreaches++;
        }

        @Override
        public void recordExpiredBeforeApproved() {
            expiredBeforeApproved++;
        }
    }

    private static final class FakeParkingSpotRepository implements ParkingSpotRepository {
        private final Map<UUID, ParkingSpot> byId = new HashMap<>();
        /** Rows the store cannot load as a spot, like a pending row whose owner was erased. */
        private final Set<UUID> unloadable = new HashSet<>();
        /** Spots whose write fails, like a constraint violation at flush. */
        private final Set<UUID> failingSaves = new HashSet<>();
        private int saves;

        @Override
        public ParkingSpot save(ParkingSpot spot) {
            if (failingSaves.contains(spot.id())) {
                throw new IllegalStateException("simulated write failure");
            }
            saves++;
            byId.put(spot.id(), spot);
            return spot;
        }

        @Override
        public Optional<ParkingSpot> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public List<ParkingSpot> findByOwnerUserId(UUID ownerUserId) {
            return byId.values().stream().filter(s -> s.isOwnedBy(ownerUserId)).toList();
        }

        @Override
        public List<ParkingSpot> findNewestByOwnerUserId(UUID ownerUserId, int limit) {
            return findByOwnerUserId(ownerUserId).stream().limit(limit).toList();
        }

        @Override
        public Optional<ParkingSpot> findByOwnerUserIdAndMediaId(UUID ownerUserId, UUID mediaId) {
            return byId.values().stream()
                    .filter(s -> s.isOwnedBy(ownerUserId) && mediaId.equals(s.mediaId()))
                    .max(Comparator.comparing(ParkingSpot::createdAt));
        }

        @Override
        public boolean existsByMediaIdAndStatusNot(UUID mediaId, ParkingSpotStatus status) {
            return byId.values().stream().anyMatch(s -> mediaId.equals(s.mediaId()) && s.status() != status);
        }

        @Override
        public void lockMediaForSpotCreation(UUID mediaId) {
            // Single-threaded fake: nothing to wait for.
        }

        /** Mirrors the store query: published, past its expiry; earliest expiry first. */
        @Override
        public List<UUID> findExpiredCandidateIds(Instant now, int batchSize) {
            return byId.values().stream()
                    .filter(spot -> isExpiredCandidate(spot, now))
                    .sorted(Comparator.comparing(ParkingSpot::expiresAt))
                    .limit(batchSize)
                    .map(ParkingSpot::id)
                    .toList();
        }

        @Override
        public Optional<ParkingSpot> claimExpiredCandidate(UUID id, Instant now) {
            if (unloadable.contains(id)) {
                // What the persistence mapper throws for a row with an unknown vehicle type.
                throw new IllegalArgumentException("No enum constant");
            }
            return findById(id).filter(spot -> isExpiredCandidate(spot, now));
        }

        private static boolean isExpiredCandidate(ParkingSpot spot, Instant now) {
            return Set.of(ParkingSpotStatus.ACTIVE, ParkingSpotStatus.VERIFIED, ParkingSpotStatus.SUSPICIOUS)
                    .contains(spot.status())
                    && spot.expiresAt() != null && spot.expiresAt().isBefore(now);
        }

        /** Mirrors the store query: pending, and overdue or unpublishable; oldest first. */
        @Override
        public List<UUID> findModerationTimeoutCandidateIds(
                Instant now, Instant unpublishableCreatedAtOrBefore, int batchSize) {
            return byId.values().stream()
                    .filter(ParkingSpot::isPendingModeration)
                    .filter(spot -> !spot.moderationDeadlineAt().isAfter(now)
                            || !spot.createdAt().isAfter(unpublishableCreatedAtOrBefore))
                    .sorted(Comparator.comparing(ParkingSpot::createdAt))
                    .limit(batchSize)
                    .map(ParkingSpot::id)
                    .toList();
        }

        @Override
        public Optional<ParkingSpot> claimPendingModeration(UUID id) {
            if (unloadable.contains(id)) {
                // What the persistence mapper throws for a pending row with media_id NULL.
                throw new NullPointerException("mediaId");
            }
            return findById(id).filter(ParkingSpot::isPendingModeration);
        }

        /** Mirrors the store query: in review, with a photo, submitted after the cutoff; oldest first. */
        @Override
        public List<ParkingSpot> findAwaitingReview(Instant createdAfter, int limit) {
            return byId.values().stream()
                    .filter(spot -> spot.status() == ParkingSpotStatus.PENDING_REVIEW)
                    .filter(spot -> spot.createdAt().isAfter(createdAfter))
                    .sorted(Comparator.comparing(ParkingSpot::createdAt).thenComparing(ParkingSpot::id))
                    .limit(limit)
                    .toList();
        }

        @Override
        public List<ParkingSpot> findNearby(double latitude, double longitude, double radiusMeters, int limit) {
            // Geo is exercised in production (PostGIS); the fake returns all candidates
            // so the application-layer visibility filter can be asserted.
            return new ArrayList<>(byId.values());
        }

        @Override
        public long countNearbyVisible(double latitude, double longitude, double radiusMeters) {
            return findNearby(latitude, longitude, radiusMeters, Integer.MAX_VALUE).size();
        }

        @Override
        public Optional<ParkingSpot> lockById(UUID id) {
            return findById(id);
        }

        @Override
        public List<ParkingSpot> lockOpenOrRecentlyFilledByOwner(UUID ownerUserId, Instant filledSince) {
            return byId.values().stream()
                    .filter(spot -> spot.ownerUserId().equals(ownerUserId))
                    .filter(spot -> !spot.status().isTerminal()
                            || (spot.status() == ParkingSpotStatus.FILLED && !spot.updatedAt().isBefore(filledSince)))
                    .sorted(Comparator.comparing(ParkingSpot::createdAt))
                    .toList();
        }

        @Override
        public Set<UUID> findMediaIdsInUse(java.util.Collection<UUID> mediaIds) {
            Set<UUID> inUse = new HashSet<>();
            byId.values().stream()
                    .filter(spot -> spot.status() != ParkingSpotStatus.REVIEW_FAILED)
                    .map(ParkingSpot::mediaId)
                    .filter(mediaIds::contains)
                    .forEach(inUse::add);
            return inUse;
        }
    }

    private static final class FakeVerificationRepository implements ParkingSpotVerificationRepository {
        private final List<ParkingSpotVerification> all = new ArrayList<>();

        @Override
        public ParkingSpotVerification save(ParkingSpotVerification verification) {
            all.add(verification);
            return verification;
        }

        @Override
        public boolean existsBySpotIdAndVerifierUserId(UUID spotId, UUID verifierUserId) {
            return all.stream().anyMatch(v -> v.spotId().equals(spotId) && v.verifierUserId().equals(verifierUserId));
        }
    }

    private static final class FakeStatusHistoryRepository implements ParkingSpotStatusHistoryRepository {
        private final List<ParkingSpotStatusHistory> all = new ArrayList<>();

        @Override
        public ParkingSpotStatusHistory save(ParkingSpotStatusHistory history) {
            all.add(history);
            return history;
        }

        @Override
        public Optional<ParkingSpotStatusHistory> findLatest(UUID spotId) {
            ParkingSpotStatusHistory latest = null;
            for (ParkingSpotStatusHistory history : all) {
                if (history.spotId().equals(spotId)) {
                    latest = history;
                }
            }
            return Optional.ofNullable(latest);
        }

        @Override
        public boolean existsBySpotIdAndReason(UUID spotId, String reason) {
            return all.stream().anyMatch(h -> h.spotId().equals(spotId) && reason.equals(h.reason()));
        }
    }

    private static final class FakeViewLogRepository implements ParkingSpotViewLogRepository {
        private final List<ParkingSpotViewLog> all = new ArrayList<>();

        @Override
        public ParkingSpotViewLog save(ParkingSpotViewLog viewLog) {
            all.add(viewLog);
            return viewLog;
        }
    }

    private static final class FakeSearchLogRepository implements ParkingSpotSearchLogRepository {
        private final List<ParkingSpotSearchLog> all = new ArrayList<>();

        @Override
        public ParkingSpotSearchLog save(ParkingSpotSearchLog searchLog) {
            all.add(searchLog);
            return searchLog;
        }

        @Override
        public List<ParkingSpotSearchLog> findBySearcherSince(UUID searcherUserId, Instant since) {
            return all.stream()
                    .filter(entry -> entry.searcherUserId().equals(searcherUserId) && entry.createdAt().isAfter(since))
                    .toList();
        }
    }

    private static final class FakeMediaAccessPort implements MediaAccessPort {
        private UUID lastRequesterUserId;
        private int requestCount;

        @Override
        public MediaAccessGrant requestAccessUrl(UUID mediaId, UUID requesterUserId, Variant variant) {
            requestCount++;
            lastRequesterUserId = requesterUserId;
            return new MediaAccessGrant(mediaId, "https://signed.example/" + mediaId,
                    NOW.plus(5, ChronoUnit.MINUTES), variant);
        }
    }

    private static final class FakeMediaReadinessPort implements MediaReadinessPort {
        private int checkCount;
        private UUID lastMediaId;
        private UUID lastOwnerUserId;
        private ParkingException toThrow;

        @Override
        public void ensureMediaReady(UUID mediaId, UUID ownerUserId) {
            checkCount++;
            lastMediaId = mediaId;
            lastOwnerUserId = ownerUserId;
            if (toThrow != null) {
                throw toThrow;
            }
        }
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<ParkingEvent> events = new ArrayList<>();

        @Override
        public void append(ParkingEvent event) {
            events.add(event);
        }
    }

    /** Records enqueued outcome-evaluation triggers; nothing is claimed or processed here. */
    private static final class RecordingOutcomeTriggerPort implements OutcomeEvaluationTriggerPort {
        private final List<OutcomeEvaluationTriggerRequest> enqueued = new ArrayList<>();
        private final List<UUID> withdrawn = new ArrayList<>();

        @Override
        public void withdrawClaim(UUID parkingSpotId, UUID triggerReference, Instant withdrawnAt) {
            withdrawn.add(triggerReference);
        }

        @Override
        public void enqueue(OutcomeEvaluationTriggerRequest trigger) {
            enqueued.add(trigger);
        }

        @Override
        public List<UUID> findPendingTriggerIds(int limit) {
            return List.of();
        }

        @Override
        public Optional<LockedTrigger> lockPending(UUID triggerId) {
            return Optional.empty();
        }

        @Override
        public void markProcessed(UUID triggerId, Instant processedAt) {}

        @Override
        public boolean recordFailure(UUID triggerId, String failureStage, Instant failedAt) {
            return false;
        }
    }

    /** Test clock whose instant can be advanced. */
    private static final class MutableClock extends Clock {
        private Instant instant;
        /** How far each read moves the clock on; zero keeps it still. */
        private Duration stepPerRead = Duration.ZERO;

        MutableClock(Instant instant) {
            this.instant = instant;
        }

        void set(Instant instant) {
            this.instant = instant;
        }

        void moveOnEachRead(Duration step) {
            this.stepPerRead = step;
        }

        @Override
        public Instant instant() {
            Instant read = instant;
            instant = instant.plus(stepPerRead);
            return read;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }
}
