package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingSessionRepository;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionCompletionReason;
import com.parkio.parking.domain.ParkingSessionCompletionType;
import com.parkio.parking.domain.ParkingSessionReminderStage;
import com.parkio.parking.domain.ParkingSessionStatus;
import com.parkio.parking.domain.ParkingSessionStalePolicy;
import com.parkio.parking.domain.ParkingSource;
import com.parkio.parking.domain.event.ParkingEvent;
import com.parkio.parking.domain.event.ParkingHistoryDeletedEvent;
import com.parkio.parking.domain.event.ParkingHistoryDeletionScope;
import com.parkio.parking.domain.event.ParkingSessionCancelledEvent;
import com.parkio.parking.domain.event.ParkingSessionCompletedEvent;
import com.parkio.parking.domain.event.ParkingSessionReminderRequestedEvent;
import com.parkio.parking.domain.event.ParkingSessionStartedEvent;
import com.parkio.parking.domain.exception.ClaimLimitReachedException;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.infrastructure.config.ParkingProperties;
import com.parkio.parking.infrastructure.metrics.ParkingSessionLifecycleMetrics;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class ParkingSessionServiceTest {

    private static final Instant NOW = Instant.parse("2026-07-21T09:00:00Z");
    private static final Comparator<ParkingSession> HISTORY_ORDER =
            Comparator.comparing(ParkingSession::getStartedAt).reversed()
                    .thenComparing(
                            session -> session.getId().toString(), Comparator.reverseOrder());

    private FakeParkingSessionRepository repository;
    private FakeParkingSpotClaimRepository claims;
    private FakeOutboxEventAppender outbox;
    private ParkingSessionService service;
    private ParkingProperties properties;

    @BeforeEach
    void setUp() {
        repository = new FakeParkingSessionRepository();
        claims = new FakeParkingSpotClaimRepository();
        outbox = new FakeOutboxEventAppender();
        properties = new ParkingProperties();
        service = service();
    }

    /** The service under test, reading {@link #properties} as a start would. */
    private ParkingSessionService service() {
        return new ParkingSessionService(
                repository,
                claims,
                outbox,
                new com.parkio.parking.application.port.ParkingOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                },
                Clock.fixed(NOW, ZoneOffset.UTC),
                ParkingSessionStalePolicy.defaults(),
                properties,
                new ParkingSessionLifecycleMetrics(new SimpleMeterRegistry()),
                new ParkingSessionStaleRowProcessor(
                        repository, outbox, ParkingSessionStalePolicy.defaults()));
    }

    @Test
    void startsSessionWhenUserHasNoActiveSession() {
        UUID userId = UUID.randomUUID();

        ParkingSession session = service.startSession(
                userId, ParkingSource.MANUAL, 41.0082, 28.9784,
                new BigDecimal("25.00"), null);

        assertThat(session.getUserId()).isEqualTo(userId);
        assertThat(session.getStatus()).isEqualTo(ParkingSessionStatus.ACTIVE);
        assertThat(session.getStartedAt()).isEqualTo(NOW);
        assertThat(repository.byId).containsKey(session.getId());
        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingSessionStartedEvent.class)
                .satisfies(event -> {
                    ParkingSessionStartedEvent started = (ParkingSessionStartedEvent) event;
                    assertThat(started.sessionId()).isEqualTo(session.getId());
                    assertThat(started.userId()).isEqualTo(userId);
                    assertThat(started.status()).isEqualTo(ParkingSessionStatus.ACTIVE);
                    assertThat(started.source()).isEqualTo(ParkingSource.MANUAL);
                    assertThat(started.startedAt()).isEqualTo(NOW);
                    assertThat(started.aggregateType()).isEqualTo(ParkingEvent.SESSION_AGGREGATE_TYPE);
                    assertThat(started.eventType()).isEqualTo(ParkingSessionStartedEvent.TYPE);
                });
    }

    @Test
    void aClaimRecordStartsAtTheClaimsInstantNotAtALaterClockRead() {
        UUID userId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        Instant claimedAt = NOW.minusMillis(7);

        ParkingSession record = service.startCommunityClaimSession(
                userId, spotId, 41.0, 29.0, NOW.plus(Duration.ofMinutes(5)), claimedAt);

        assertThat(record.getStartedAt()).isEqualTo(claimedAt);
        assertThat(record.getCommunitySpotId()).isEqualTo(spotId);
        assertThat(record.getClaimUndoUntil()).isEqualTo(NOW.plus(Duration.ofMinutes(5)));
        assertThat(outbox.events).singleElement()
                .isInstanceOfSatisfying(ParkingSessionStartedEvent.class,
                        event -> assertThat(event.startedAt()).isEqualTo(claimedAt));
    }

    @Test
    void theClaimLimitsAreSettingsAndTheLongerWaitIsAnswered() {
        properties.getClaim().setMaxPerHour(2);
        properties.getClaim().setMaxPerDay(3);
        service = service();
        UUID userId = UUID.randomUUID();
        claimAndLeave(userId, NOW.minus(Duration.ofHours(24)).minus(Duration.ofMinutes(10)));
        claimAndLeave(userId, NOW.minus(Duration.ofHours(23)));
        claimAndLeave(userId, NOW.minus(Duration.ofMinutes(50)));
        outbox.events.clear();
        // The first claim is exactly a day older than this one and no longer counts.
        claimAndLeave(userId, NOW.minus(Duration.ofMinutes(10)));

        assertThatThrownBy(() -> claim(userId, NOW))
                .isInstanceOfSatisfying(ClaimLimitReachedException.class, refusal -> {
                    assertThat(refusal.errorCode()).isEqualTo(ParkingErrorCode.CLAIM_LIMIT_REACHED);
                    // Ten minutes for the hour, an hour for the day.
                    assertThat(refusal.retryAfter()).isEqualTo(Duration.ofHours(1));
                    assertThat(refusal).hasMessageContaining("2 spots in 60 minutes and 3 in 24 hours");
                });

        assertThat(claims.byRecordId.values()).filteredOn(claim -> claim.claimedAt().equals(NOW)).isEmpty();
        assertThat(outbox.events).hasSize(2);
        claim(UUID.randomUUID(), NOW);
    }

    @Test
    void aClaimLimitBelowOneStopsTheStart() {
        properties.getClaim().setMaxPerHour(0);
        assertThatThrownBy(this::service).isInstanceOf(IllegalArgumentException.class);
        properties.getClaim().setMaxPerHour(1);
        properties.getClaim().setMaxPerDay(0);
        assertThatThrownBy(this::service).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aClaimTakenBackByAnImageWithoutTheClaimsTableIsKnownFromItsRecord() {
        UUID userId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ParkingSession record = ParkingSession.startCommunityClaim(
                userId, spotId, 41.0, 29.0, NOW.plus(Duration.ofMinutes(5)), NOW);
        record.cancel(NOW);
        record.markClaimUndone(NOW);
        repository.save(record);

        assertThatThrownBy(() -> service.startCommunityClaimSession(
                userId, spotId, 41.0, 29.0, NOW.plus(Duration.ofMinutes(5)), NOW))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.SPOT_ALREADY_GIVEN_BACK);
        assertThat(outbox.events).isEmpty();
    }

    private ParkingSession claim(UUID userId, Instant at) {
        return service.startCommunityClaimSession(
                userId, UUID.randomUUID(), 41.0, 29.0, at.plus(Duration.ofMinutes(5)), at);
    }

    private void claimAndLeave(UUID userId, Instant at) {
        service.completeSession(userId, claim(userId, at).getId());
    }

    @Test
    void rejectsSecondActiveSessionForSameUserWithoutEvent() {
        UUID userId = UUID.randomUUID();
        service.startSession(userId, ParkingSource.AUTO, 41.0, 29.0, null, null);
        outbox.events.clear();

        assertThatThrownBy(() -> service.startSession(
                userId, ParkingSource.MANUAL, 41.1, 29.1, null, null))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void completesAndCancelsEmitTerminalEventsWithoutCoordinates() {
        UUID firstUser = UUID.randomUUID();
        UUID secondUser = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                firstUser, ParkingSource.FACILITY, 41.0, 29.0, null, null);
        ParkingSession cancelled = service.startSession(
                secondUser, ParkingSource.CURB, 40.9, 29.1, null, null);
        outbox.events.clear();

        assertThat(service.completeSession(firstUser, completed.getId()).getStatus())
                .isEqualTo(ParkingSessionStatus.COMPLETED);
        assertThat(service.cancelSession(secondUser, cancelled.getId()).getStatus())
                .isEqualTo(ParkingSessionStatus.CANCELLED);

        assertThat(outbox.events).hasSize(2);
        assertThat(outbox.events.get(0)).isInstanceOf(ParkingSessionCompletedEvent.class)
                .satisfies(event -> {
                    ParkingSessionCompletedEvent completedEvent = (ParkingSessionCompletedEvent) event;
                    assertThat(completedEvent.sessionId()).isEqualTo(completed.getId());
                    assertThat(completedEvent.status()).isEqualTo(ParkingSessionStatus.COMPLETED);
                    assertThat(completedEvent.source()).isEqualTo(ParkingSource.FACILITY);
                    assertThat(completedEvent.startedAt()).isEqualTo(NOW);
                    assertThat(completedEvent.endedAt()).isEqualTo(NOW);
                });
        assertThat(outbox.events.get(1)).isInstanceOf(ParkingSessionCancelledEvent.class)
                .satisfies(event -> {
                    ParkingSessionCancelledEvent cancelledEvent = (ParkingSessionCancelledEvent) event;
                    assertThat(cancelledEvent.sessionId()).isEqualTo(cancelled.getId());
                    assertThat(cancelledEvent.status()).isEqualTo(ParkingSessionStatus.CANCELLED);
                    assertThat(cancelledEvent.source()).isEqualTo(ParkingSource.CURB);
                    assertThat(cancelledEvent.endedAt()).isEqualTo(NOW);
                });
    }

    @Test
    void completeAfterCancelEmitsNoSecondTerminalEvent() {
        UUID userId = UUID.randomUUID();
        ParkingSession session = service.startSession(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        service.cancelSession(userId, session.getId());
        outbox.events.clear();

        assertThatThrownBy(() -> service.completeSession(userId, session.getId()))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.PARKING_SESSION_NOT_ACTIVE);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void communityStartEmitsStartedWithCommunitySource() {
        UUID userId = UUID.randomUUID();

        ParkingSession session = service.startSession(
                userId, ParkingSource.COMMUNITY, 41.0, 29.0, null, null);

        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingSessionStartedEvent.class)
                .extracting(event -> ((ParkingSessionStartedEvent) event).source())
                .isEqualTo(ParkingSource.COMMUNITY);
        assertThat(session.getParkingSource()).isEqualTo(ParkingSource.COMMUNITY);
    }

    @Test
    void notFoundTerminalTransitionEmitsNoEvent() {
        UUID userId = UUID.randomUUID();
        outbox.events.clear();

        assertThatThrownBy(() -> service.completeSession(userId, UUID.randomUUID()))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.PARKING_SESSION_NOT_FOUND);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void singleTerminalDeleteEmitsOneHistoryDeletedEvent() {
        UUID owner = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        service.completeSession(owner, completed.getId());
        outbox.events.clear();

        service.deleteTerminalSession(owner, completed.getId());

        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingHistoryDeletedEvent.class)
                .satisfies(event -> {
                    ParkingHistoryDeletedEvent deleted = (ParkingHistoryDeletedEvent) event;
                    assertThat(deleted.eventType()).isEqualTo(ParkingHistoryDeletedEvent.TYPE);
                    assertThat(deleted.userId()).isEqualTo(owner);
                    assertThat(deleted.scope()).isEqualTo(ParkingHistoryDeletionScope.SINGLE_TERMINAL_SESSION);
                    assertThat(deleted.sessionId()).isEqualTo(completed.getId());
                    assertThat(deleted.deletedCount()).isEqualTo(1);
                    assertThat(deleted.occurredAt()).isEqualTo(NOW);
                    assertThat(deleted.aggregateId()).isEqualTo(completed.getId());
                    assertThat(deleted.aggregateType()).isEqualTo(ParkingEvent.SESSION_AGGREGATE_TYPE);
                });
    }

    @Test
    void bulkTerminalDeleteEmitsOneHistoryDeletedEventWithDeletedCount() {
        UUID owner = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        service.completeSession(owner, completed.getId());
        ParkingSession cancelled = service.startSession(
                owner, ParkingSource.AUTO, 41.1, 29.1, null, null);
        service.cancelSession(owner, cancelled.getId());
        outbox.events.clear();

        service.deleteTerminalHistory(owner);

        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingHistoryDeletedEvent.class)
                .satisfies(event -> {
                    ParkingHistoryDeletedEvent deleted = (ParkingHistoryDeletedEvent) event;
                    assertThat(deleted.scope()).isEqualTo(ParkingHistoryDeletionScope.ALL_TERMINAL_HISTORY);
                    assertThat(deleted.sessionId()).isNull();
                    assertThat(deleted.deletedCount()).isEqualTo(2);
                    assertThat(deleted.userId()).isEqualTo(owner);
                    assertThat(deleted.aggregateId()).isEqualTo(owner);
                    assertThat(deleted.occurredAt()).isEqualTo(NOW);
                });
    }

    @Test
    void deleteOperationsDoNotEmitWhenNothingWasRemoved() {
        UUID owner = UUID.randomUUID();
        outbox.events.clear();

        service.deleteTerminalSession(owner, UUID.randomUUID());
        service.deleteTerminalHistory(owner);
        service.deleteTerminalHistory(owner);

        assertThat(outbox.events).isEmpty();
    }

    @Test
    void idempotentSingleDeleteEmitsNoSecondHistoryDeletedEvent() {
        UUID owner = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        service.completeSession(owner, completed.getId());
        service.deleteTerminalSession(owner, completed.getId());
        outbox.events.clear();

        service.deleteTerminalSession(owner, completed.getId());

        assertThat(outbox.events).isEmpty();
    }

    @Test
    void completesAndCancelsOnlyOwnedSessions() {
        UUID firstUser = UUID.randomUUID();
        UUID secondUser = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                firstUser, ParkingSource.FACILITY, 41.0, 29.0, null, null);
        ParkingSession cancelled = service.startSession(
                secondUser, ParkingSource.CURB, 40.9, 29.1, null, null);
        int savesBeforeTransitions = repository.saveCalls;
        outbox.events.clear();

        assertThat(service.completeSession(firstUser, completed.getId()).getStatus())
                .isEqualTo(ParkingSessionStatus.COMPLETED);
        assertThat(service.cancelSession(secondUser, cancelled.getId()).getStatus())
                .isEqualTo(ParkingSessionStatus.CANCELLED);
        assertThat(repository.saveCalls).isEqualTo(savesBeforeTransitions + 2);
        assertThat(outbox.events).hasSize(2);

        assertThatThrownBy(() -> service.completeSession(secondUser, completed.getId()))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.PARKING_SESSION_NOT_FOUND);
        assertThat(outbox.events).hasSize(2);
    }

    @Test
    void activeAndHistoryQueriesRemainSeparated() {
        UUID userId = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                userId, ParkingSource.COMMUNITY, 41.0, 29.0, null, null);
        service.completeSession(userId, completed.getId());
        ParkingSession active = service.startSession(
                userId, ParkingSource.AUTO, 41.1, 29.1, null, null);

        assertThat(service.findActive(userId)).contains(active);
        assertThat(service.findHistory(userId, 10).sessions())
                .containsExactly(completed)
                .allMatch(session -> !session.isActive());
    }

    @Test
    void returnsBoundedHistoryWithStableTimestampAndIdCursorOrdering() {
        UUID userId = UUID.randomUUID();
        ParkingSession sameTimeFirst = terminalSession(userId, NOW.minusSeconds(10));
        ParkingSession sameTimeSecond = terminalSession(userId, NOW.minusSeconds(10));
        ParkingSession older = terminalSession(userId, NOW.minusSeconds(20));
        ParkingSession oldest = terminalSession(userId, NOW.minusSeconds(30));
        ParkingSession active = ParkingSession.start(
                userId, ParkingSource.AUTO, 41.2, 29.2, null, null, NOW);
        repository.save(active);

        List<ParkingSession> expected = new ArrayList<>(
                List.of(sameTimeFirst, sameTimeSecond, older, oldest));
        expected.sort(HISTORY_ORDER);

        ParkingSessionHistoryPage firstPage = service.findHistory(userId, 2);

        assertThat(firstPage.sessions()).containsExactlyElementsOf(expected.subList(0, 2));
        assertThat(firstPage.hasNext()).isTrue();

        ParkingSessionHistoryCursor cursor = firstPage.nextCursor().orElseThrow();
        ParkingSessionHistoryPage secondPage = service.findHistory(userId, cursor, 2);

        assertThat(secondPage.sessions()).containsExactlyElementsOf(expected.subList(2, 4));
        assertThat(secondPage.hasNext()).isFalse();
        assertThat(secondPage.nextCursor()).isEmpty();
        assertThat(firstPage.sessions()).doesNotContain(active);
        assertThat(secondPage.sessions()).doesNotContain(active);
    }

    @Test
    void rejectsUnboundedHistoryPageSizes() {
        UUID userId = UUID.randomUUID();

        assertThatThrownBy(() -> service.findHistory(userId, 0))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("history pageSize must be between 1 and 100");
        assertThatThrownBy(() -> service.findHistory(userId, 101))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("history pageSize must be between 1 and 100");
    }

    @Test
    void deletesOwnedTerminalSessionsAndIsIdempotentForMissingIds() {
        UUID owner = UUID.randomUUID();
        UUID stranger = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                owner, ParkingSource.MANUAL, 41.0082, 28.9784, null, null);
        service.completeSession(owner, completed.getId());
        ParkingSession cancelled = service.startSession(
                owner, ParkingSource.AUTO, 41.1, 29.1, null, null);
        service.cancelSession(owner, cancelled.getId());
        ParkingSession foreign = service.startSession(
                stranger, ParkingSource.CURB, 40.0, 29.0, null, null);
        service.completeSession(stranger, foreign.getId());

        service.deleteTerminalSession(owner, completed.getId());
        assertThat(repository.byId).doesNotContainKey(completed.getId());

        service.deleteTerminalSession(owner, completed.getId());
        service.deleteTerminalSession(owner, UUID.randomUUID());
        service.deleteTerminalSession(owner, foreign.getId());
        assertThat(repository.byId).containsKey(foreign.getId());
        assertThat(repository.byId).containsKey(cancelled.getId());
    }

    @Test
    void rejectsDeletingOwnedActiveSessionWithoutMutation() {
        UUID owner = UUID.randomUUID();
        ParkingSession active = service.startSession(
                owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        outbox.events.clear();

        assertThatThrownBy(() -> service.deleteTerminalSession(owner, active.getId()))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.PARKING_SESSION_NOT_TERMINAL);
        assertThat(repository.byId).containsKey(active.getId());
        assertThat(service.findActive(owner)).contains(active);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void bulkDeleteWithNoTerminalHistoryEmitsNoEvent() {
        UUID owner = UUID.randomUUID();
        service.startSession(owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        outbox.events.clear();

        service.deleteTerminalHistory(owner);

        assertThat(outbox.events).isEmpty();
    }

    @Test
    void deleteHistoryRemovesOnlyOwnedTerminalRowsAndPreservesActive() {
        UUID owner = UUID.randomUUID();
        UUID stranger = UUID.randomUUID();
        ParkingSession completed = service.startSession(
                owner, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        service.completeSession(owner, completed.getId());
        ParkingSession cancelled = service.startSession(
                owner, ParkingSource.AUTO, 41.1, 29.1, null, null);
        service.cancelSession(owner, cancelled.getId());
        ParkingSession active = service.startSession(
                owner, ParkingSource.CURB, 41.2, 29.2, null, null);
        ParkingSession foreign = service.startSession(
                stranger, ParkingSource.FACILITY, 40.0, 29.0, null, null);
        service.completeSession(stranger, foreign.getId());

        service.deleteTerminalHistory(owner);
        service.deleteTerminalHistory(owner);

        assertThat(repository.byId).doesNotContainKeys(completed.getId(), cancelled.getId());
        assertThat(repository.byId).containsKeys(active.getId(), foreign.getId());
        assertThat(service.findActive(owner)).contains(active);
        assertThat(service.findHistory(owner, 10).sessions()).isEmpty();
        assertThat(service.findHistory(stranger, 10).sessions()).containsExactly(foreign);
    }

    @Test
    void confirmActiveExtendsHeartbeatWithoutEmittingLifecycleEvent() {
        UUID userId = UUID.randomUUID();
        ParkingSession session = service.startSession(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null);
        outbox.events.clear();

        ParkingSession confirmed = service.confirmActiveSession(userId, session.getId());

        assertThat(confirmed.getLastConfirmedAt()).isEqualTo(NOW);
        assertThat(confirmed.getStatus()).isEqualTo(ParkingSessionStatus.ACTIVE);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void autoCompleteStaleSessionsCompletesWithAutoTypeAndEmitsCompletedEventOnce() {
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minus(ParkingSessionStalePolicy.defaults().autoCompleteAfter())
                .minusSeconds(60);
        ParkingSession stale = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        stale.markReminderSent(ParkingSessionReminderStage.SECOND, NOW.minus(Duration.ofHours(24)));
        repository.save(stale);
        outbox.events.clear();

        int first = service.autoCompleteStaleSessions(10);
        int second = service.autoCompleteStaleSessions(10);

        assertThat(first).isEqualTo(1);
        assertThat(second).isEqualTo(0);
        ParkingSession saved = repository.byId.get(stale.getId());
        assertThat(saved.getStatus()).isEqualTo(ParkingSessionStatus.COMPLETED);
        assertThat(saved.getCompletionType()).isEqualTo(ParkingSessionCompletionType.AUTO);
        assertThat(saved.getCompletionReason()).isEqualTo(ParkingSessionCompletionReason.AUTO_TIMEOUT);
        assertThat(outbox.events).singleElement().isInstanceOf(ParkingSessionCompletedEvent.class)
                .satisfies(event -> {
                    ParkingSessionCompletedEvent completed = (ParkingSessionCompletedEvent) event;
                    assertThat(completed.completionReason())
                            .isEqualTo(ParkingSessionCompletionReason.AUTO_TIMEOUT);
                    assertThat(completed.sessionDurationSeconds()).isNotNull();
                });
    }

    @Test
    void autoCompleteSkipsSessionsConfirmedWithinSeventyTwoHours() {
        // With reminders on the missing second reminder alone would keep it.
        properties.getSession().setRemindersEnabled(false);
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minus(ParkingSessionStalePolicy.defaults().autoCompleteAfter())
                .minusSeconds(60);
        ParkingSession session = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        session.confirmActive(NOW.minusSeconds(3600));
        repository.save(session);
        outbox.events.clear();

        assertThat(service.autoCompleteStaleSessions(10)).isZero();
        assertThat(repository.byId.get(session.getId()).isActive()).isTrue();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void autoCompleteRespectsFeatureFlag() {
        properties.getSession().setAutoCompleteEnabled(false);
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minus(ParkingSessionStalePolicy.defaults().autoCompleteAfter())
                .minusSeconds(60);
        ParkingSession stale = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        stale.markReminderSent(ParkingSessionReminderStage.SECOND, NOW.minus(Duration.ofHours(24)));
        repository.save(stale);
        outbox.events.clear();

        assertThat(service.autoCompleteStaleSessionsPage(10).exhausted()).isTrue();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void sendDueRemindersPublishesOncePerStage() {
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minus(ParkingSessionStalePolicy.defaults().confirmAfter())
                .minusSeconds(60);
        ParkingSession session = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        repository.save(session);
        outbox.events.clear();

        ParkingSessionStaleBatchResult first =
                service.sendDueRemindersPage(ParkingSessionReminderStage.FIRST, 10);
        ParkingSessionStaleBatchResult again =
                service.sendDueRemindersPage(ParkingSessionReminderStage.FIRST, 10);

        assertThat(first.succeeded()).isEqualTo(1);
        assertThat(again.exhausted()).isTrue();
        assertThat(repository.byId.get(session.getId()).getReminderStage())
                .isEqualTo(ParkingSessionReminderStage.FIRST);
        assertThat(outbox.events).singleElement()
                .isInstanceOf(ParkingSessionReminderRequestedEvent.class);
    }

    @Test
    void retentionDisabledByDefault() {
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minusSeconds(86_400);
        ParkingSession completed = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        completed.complete(started.plusSeconds(1), ParkingSessionCompletionReason.MANUAL);
        repository.save(completed);

        assertThat(service.purgeExpiredHistoryPage(10).exhausted()).isTrue();
        assertThat(repository.byId).containsKey(completed.getId());
    }

    @Test
    void retentionDeletesOldTerminalSessionsWhenEnabled() {
        properties.getSession().setRetentionEnabled(true);
        properties.getSession().setRetentionAfter(java.time.Duration.ofDays(1));
        UUID userId = UUID.randomUUID();
        Instant started = NOW.minus(java.time.Duration.ofDays(10));
        ParkingSession completed = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, started);
        completed.complete(started.plusSeconds(1), ParkingSessionCompletionReason.MANUAL);
        repository.save(completed);

        ParkingSessionStaleBatchResult result = service.purgeExpiredHistoryPage(10);

        assertThat(result.succeeded()).isEqualTo(1);
        assertThat(repository.byId).doesNotContainKey(completed.getId());
    }

    @Test
    void manualCompleteSetsManualCompletionType() {
        UUID userId = UUID.randomUUID();
        ParkingSession session = service.startSession(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null);

        ParkingSession completed = service.completeSession(userId, session.getId());

        assertThat(completed.getCompletionType()).isEqualTo(ParkingSessionCompletionType.MANUAL);
        assertThat(completed.getCompletionReason()).isEqualTo(ParkingSessionCompletionReason.MANUAL);
    }

    private ParkingSession terminalSession(UUID userId, Instant startedAt) {
        ParkingSession session = ParkingSession.start(
                userId, ParkingSource.MANUAL, 41.0, 29.0, null, null, startedAt);
        session.complete(startedAt.plusSeconds(1), ParkingSessionCompletionType.MANUAL);
        return repository.save(session);
    }

    private static final class FakeParkingSessionRepository implements ParkingSessionRepository {

        private final Map<UUID, ParkingSession> byId = new LinkedHashMap<>();
        private int saveCalls;

        @Override
        public ParkingSession save(ParkingSession session) {
            saveCalls++;
            byId.put(session.getId(), session);
            return session;
        }

        @Override
        public Optional<ParkingSession> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<ParkingSession> findActiveByUserId(UUID userId) {
            return byId.values().stream()
                    .filter(session -> session.getUserId().equals(userId))
                    .filter(ParkingSession::isActive)
                    .findFirst();
        }

        @Override
        public Optional<ParkingSession> findByIdAndUserId(UUID id, UUID userId) {
            return Optional.ofNullable(byId.get(id))
                    .filter(session -> session.getUserId().equals(userId));
        }

        @Override
        public ParkingSessionHistoryPage findHistoryByUserId(UUID userId, int pageSize) {
            return page(historyFor(userId), pageSize);
        }

        @Override
        public ParkingSessionHistoryPage findHistoryByUserId(
                UUID userId, ParkingSessionHistoryCursor cursor, int pageSize) {
            List<ParkingSession> remaining = historyFor(userId).stream()
                    .filter(session -> session.getStartedAt().isBefore(cursor.startedAt())
                            || (session.getStartedAt().equals(cursor.startedAt())
                                    && session.getId().toString().compareTo(cursor.id().toString()) < 0))
                    .toList();
            return page(remaining, pageSize);
        }

        @Override
        public int deleteTerminalByIdAndUserId(UUID id, UUID userId) {
            ParkingSession existing = byId.get(id);
            if (existing == null
                    || !existing.getUserId().equals(userId)
                    || existing.isActive()) {
                return 0;
            }
            byId.remove(id);
            return 1;
        }

        @Override
        public int deleteAllTerminalByUserId(UUID userId) {
            List<UUID> removable = byId.values().stream()
                    .filter(session -> session.getUserId().equals(userId))
                    .filter(session -> !session.isActive())
                    .map(ParkingSession::getId)
                    .toList();
            removable.forEach(byId::remove);
            return removable.size();
        }

        @Override
        public Optional<ParkingSession> findLatestCommunityClaim(UUID spotId, UUID userId) {
            return byId.values().stream()
                    .filter(session -> spotId.equals(session.getCommunitySpotId()))
                    .filter(session -> session.getUserId().equals(userId))
                    .reduce((first, second) -> second);
        }

        @Override
        public boolean existsUndoneCommunityClaim(UUID spotId, UUID userId) {
            return byId.values().stream()
                    .anyMatch(session -> spotId.equals(session.getCommunitySpotId())
                            && session.getUserId().equals(userId)
                            && session.getClaimUndoneAt() != null);
        }

        @Override
        public Optional<ParkingSessionStatus> findStatusByIdAndUserId(UUID id, UUID userId) {
            return Optional.ofNullable(byId.get(id))
                    .filter(session -> session.getUserId().equals(userId))
                    .map(ParkingSession::getStatus);
        }

        @Override
        public List<ParkingSession> findStaleActiveCandidates(
                Instant confirmedAtOrBefore, Instant startedAtOrBefore, int limit) {
            return activeOldestConfirmationFirst(limit, session ->
                    !confirmedAt(session).isAfter(confirmedAtOrBefore)
                            && !session.getStartedAt().isAfter(startedAtOrBefore));
        }

        @Override
        public List<ParkingSession> findRemindedStaleCandidates(
                Instant secondReminderAtOrBefore, Instant confirmedAtOrBefore, Instant startedAtOrBefore, int limit) {
            return activeOldestConfirmationFirst(limit, session ->
                    session.getSecondReminderAt() != null
                            && !session.getSecondReminderAt().isAfter(secondReminderAtOrBefore)
                            && !confirmedAt(session).isAfter(confirmedAtOrBefore)
                            && !session.getStartedAt().isAfter(startedAtOrBefore));
        }

        @Override
        public List<ParkingSession> findFirstReminderCandidates(
                Instant confirmedAtOrBefore, Instant secondDueAtOrBefore, int limit) {
            return activeOldestConfirmationFirst(limit, session ->
                    session.getReminderStage() == ParkingSessionReminderStage.NONE
                            && !confirmedAt(session).isAfter(confirmedAtOrBefore)
                            && confirmedAt(session).isAfter(secondDueAtOrBefore));
        }

        @Override
        public List<ParkingSession> findSecondReminderCandidates(
                Instant confirmedAtOrBefore, Instant startedAtOrBefore, int limit) {
            return activeOldestConfirmationFirst(limit, session ->
                    session.getReminderStage() != ParkingSessionReminderStage.SECOND
                            && !confirmedAt(session).isAfter(confirmedAtOrBefore)
                            && !session.getStartedAt().isAfter(startedAtOrBefore));
        }

        private List<ParkingSession> activeOldestConfirmationFirst(int limit, Predicate<ParkingSession> filter) {
            if (limit < 1) {
                throw new IllegalArgumentException("limit must be positive");
            }
            return byId.values().stream()
                    .filter(ParkingSession::isActive)
                    .filter(filter)
                    .sorted(Comparator
                            .comparing(FakeParkingSessionRepository::confirmedAt)
                            .thenComparing(ParkingSession::getStartedAt)
                            .thenComparing(session -> session.getId().toString()))
                    .limit(limit)
                    .toList();
        }

        private static Instant confirmedAt(ParkingSession session) {
            return session.getLastConfirmedAt() != null ? session.getLastConfirmedAt() : session.getStartedAt();
        }

        @Override
        public long countByStatus(ParkingSessionStatus status) {
            return byId.values().stream().filter(session -> session.getStatus() == status).count();
        }

        @Override
        public int deleteTerminalEndedAtOrBefore(Instant endedAtOrBefore, int limit) {
            if (limit < 1) {
                throw new IllegalArgumentException("limit must be positive");
            }
            List<UUID> removable = byId.values().stream()
                    .filter(session -> !session.isActive())
                    .filter(session -> session.getEndedAt() != null
                            && !session.getEndedAt().isAfter(endedAtOrBefore))
                    .sorted(Comparator.comparing(ParkingSession::getEndedAt)
                            .thenComparing(session -> session.getId().toString()))
                    .limit(limit)
                    .map(ParkingSession::getId)
                    .toList();
            removable.forEach(byId::remove);
            return removable.size();
        }

        private List<ParkingSession> historyFor(UUID userId) {
            List<ParkingSession> history = new ArrayList<>(byId.values().stream()
                    .filter(session -> session.getUserId().equals(userId))
                    .filter(session -> !session.isActive())
                    .toList());
            history.sort(HISTORY_ORDER);
            return List.copyOf(history);
        }

        private static ParkingSessionHistoryPage page(
                List<ParkingSession> history, int pageSize) {
            ParkingSessionRepository.requireValidHistoryPageSize(pageSize);
            boolean hasNext = history.size() > pageSize;
            return new ParkingSessionHistoryPage(
                    history.subList(0, Math.min(history.size(), pageSize)), hasNext);
        }
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<ParkingEvent> events = new ArrayList<>();

        @Override
        public void append(ParkingEvent event) {
            events.add(event);
        }
    }
}
