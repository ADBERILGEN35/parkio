package com.parkio.analytics.application;

import com.parkio.analytics.application.port.AnalyticsOwnerFence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.analytics.application.event.NotificationCreatedEvent;
import com.parkio.analytics.application.event.ParkingSpotClaimedEvent;
import com.parkio.analytics.application.event.ParkingSpotCreatedEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectedEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.analytics.application.event.ParkingSpotVerifiedEvent;
import com.parkio.analytics.application.event.PointsEarnedEvent;
import com.parkio.analytics.application.event.UserLevelChangedEvent;
import com.parkio.analytics.application.port.AnalyticsEventRepository;
import com.parkio.analytics.application.port.DailyAnalyticsSnapshotRepository;
import com.parkio.analytics.application.port.InboxEventRepository;
import com.parkio.analytics.application.port.ParkingAnalyticsSnapshotRepository;
import com.parkio.analytics.application.port.ProducerMilestoneRepository;
import com.parkio.analytics.application.port.UserAnalyticsSnapshotRepository;
import com.parkio.analytics.application.result.OverviewView;
import com.parkio.analytics.domain.AnalyticsEvent;
import com.parkio.analytics.domain.AnalyticsMetricType;
import com.parkio.analytics.domain.DailyAnalyticsSnapshot;
import com.parkio.analytics.domain.ParkingAnalyticsSnapshot;
import com.parkio.analytics.domain.UserAnalyticsSnapshot;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Behavioural unit tests for {@link AnalyticsApplicationService} using in-memory fake
 * ports — no Spring, no DB.
 */
class AnalyticsApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");

    private FakeAnalyticsEventRepository events;
    private FakeDailyRepository daily;
    private FakeUserRepository users;
    private FakeParkingRepository parking;
    private FakeInboxRepository inbox;
    private AnalyticsApplicationService service;
    private final java.util.Set<UUID> countedSpots = new java.util.HashSet<>();

    @BeforeEach
    void setUp() {
        events = new FakeAnalyticsEventRepository();
        daily = new FakeDailyRepository();
        users = new FakeUserRepository();
        parking = new FakeParkingRepository();
        inbox = new FakeInboxRepository();
        service = new AnalyticsApplicationService(events, daily, users, parking, inbox,
                new AnalyticsOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) { return true; }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                },
                new FakeMilestones(), (spot, countedAt) -> countedSpots.add(spot), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void parkingCreatedIncrementsMetrics() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotCreated(
                new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, NOW));

        assertThat(service.getOverview().totalParkingCreated()).isEqualTo(1);
        assertThat(events.all).hasSize(1);
        assertThat(parking.byType).containsKey(AnalyticsMetricType.PARKING_CREATED);
        assertThat(users.byKey).containsKey(key(owner, AnalyticsMetricType.PARKING_CREATED));
    }

    @Test
    void parkingVerifiedIncrementsMetrics() {
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "AVAILABLE", NOW));

        assertThat(service.getOverview().totalParkingVerified()).isEqualTo(1);
    }

    @Test
    void pointsEarnedIncrementsMetricsBySumValue() {
        UUID user = UUID.randomUUID();
        service.handlePointsEarned(new PointsEarnedEvent(
                UUID.randomUUID(), user, 20, "PARKING_VERIFIED", 20, UUID.randomUUID(), NOW));

        assertThat(service.getOverview().totalPointsEarned()).isEqualTo(20);
        // Points accumulate as sum_value, counts as the number of events.
        assertThat(users.byKey.get(key(user, AnalyticsMetricType.POINTS_EARNED)).sumValue()).isEqualTo(20);
    }

    @Test
    void levelUpIncrementsMetrics() {
        service.handleUserLevelChanged(new UserLevelChangedEvent(
                UUID.randomUUID(), UUID.randomUUID(), 1, 2, 100, NOW));

        assertThat(service.getOverview().totalLevelUps()).isEqualTo(1);
    }

    @Test
    void dailyRowsWithoutARangeCoverTheLatest366Days() {
        createdOn("2026-06-07T08:00:00Z");
        createdOn("2025-06-07T08:00:00Z");
        createdOn("2025-06-06T08:00:00Z");

        assertThat(service.getDailySnapshots(null, null))
                .extracting(DailyAnalyticsSnapshot::snapshotDate)
                .containsExactly(LocalDate.parse("2025-06-07"), LocalDate.parse("2026-06-07"));
    }

    @Test
    void dailyRowsFollowTheRequestedRange() {
        createdOn("2026-01-01T08:00:00Z");
        createdOn("2026-02-01T08:00:00Z");
        createdOn("2026-03-01T08:00:00Z");

        assertThat(service.getDailySnapshots(LocalDate.parse("2026-01-15"), LocalDate.parse("2026-03-01")))
                .extracting(DailyAnalyticsSnapshot::snapshotDate)
                .containsExactly(LocalDate.parse("2026-02-01"), LocalDate.parse("2026-03-01"));
        assertThat(service.getDailySnapshots(null, LocalDate.parse("2026-01-31")))
                .extracting(DailyAnalyticsSnapshot::snapshotDate)
                .containsExactly(LocalDate.parse("2026-01-01"));
    }

    @Test
    void anInvertedOrTooLongDailyRangeIsRejected() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                service.getDailySnapshots(LocalDate.parse("2026-03-01"), LocalDate.parse("2026-02-01")))
                .isInstanceOf(com.parkio.analytics.domain.exception.AnalyticsException.class);
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                service.getDailySnapshots(LocalDate.parse("2025-01-01"), LocalDate.parse("2026-01-02")))
                .isInstanceOf(com.parkio.analytics.domain.exception.AnalyticsException.class);
    }

    private void createdOn(String instant) {
        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), Instant.parse(instant)));
    }

    @Test
    void levelDecreaseIsNotALevelUp() {
        service.handleUserLevelChanged(new UserLevelChangedEvent(
                UUID.randomUUID(), UUID.randomUUID(), 2, 1, 95, NOW));

        assertThat(service.getOverview().totalLevelUps()).isZero();
        assertThat(events.all).isEmpty();
    }

    @Test
    void illegalOrRiskyReportIsNotAVerification() {
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW));

        assertThat(service.getOverview().totalParkingVerified()).isZero();
        assertThat(events.all).isEmpty();
    }

    @Test
    void moderatorRejectionIncrementsRejected() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), spot, owner, UUID.randomUUID(), UUID.randomUUID(), "FAKE_PHOTO", NOW));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
        assertThat(events.all).singleElement().satisfies(event -> {
            assertThat(event.relatedEntityId()).isEqualTo(spot);
            assertThat(event.userId()).isEqualTo(owner);
        });
    }

    @Test
    void moderatorRejectionWithoutOwnerStillCounts() {
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), null, UUID.randomUUID(), UUID.randomUUID(),
                "FAKE_PHOTO", NOW));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
        assertThat(users.byKey).isEmpty();
    }

    @Test
    void notificationCreatedIncrementsMetrics() {
        service.handleNotificationCreated(new NotificationCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "LEVEL_UP", "IN_APP", NOW));

        assertThat(service.getOverview().totalNotificationsCreated()).isEqualTo(1);
    }

    @Test
    void duplicateEventIsSkipped() {
        ParkingSpotCreatedEvent event =
                new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), NOW);

        service.handleParkingSpotCreated(event);
        service.handleParkingSpotCreated(event); // redelivery

        assertThat(service.getOverview().totalParkingCreated()).isEqualTo(1);
        assertThat(events.all).hasSize(1);
    }

    @Test
    void overviewAggregatesAcrossEventTypes() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, NOW));
        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), "AVAILABLE", NOW));
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));
        service.handleParkingSpotRejected(new ParkingSpotRejectedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), "ILLEGAL_OR_RISKY", NOW));
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), owner, 20, "PARKING_VERIFIED", 20, UUID.randomUUID(), NOW));
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), owner, 30, "PARKING_CLAIMED", 50, UUID.randomUUID(), NOW));
        service.handleUserLevelChanged(new UserLevelChangedEvent(UUID.randomUUID(), owner, 1, 2, 50, NOW));
        service.handleNotificationCreated(new NotificationCreatedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, "LEVEL_UP", "IN_APP", NOW));

        OverviewView overview = service.getOverview();
        assertThat(overview.totalParkingCreated()).isEqualTo(1);
        assertThat(overview.totalParkingVerified()).isEqualTo(1);
        assertThat(overview.totalParkingClaimed()).isEqualTo(1);
        assertThat(overview.totalParkingRejected()).isEqualTo(1);
        assertThat(overview.totalPointsEarned()).isEqualTo(50); // 20 + 30
        assertThat(overview.totalLevelUps()).isEqualTo(1);
        assertThat(overview.totalNotificationsCreated()).isEqualTo(1);
    }

    // --- Rejected: one per spot, only rejections parking-service applied -----------------

    private ParkingSpotRejectedByModeratorEvent moderatorDecision(UUID spot, Instant at) {
        return new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), spot, UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "FAKE_PHOTO", at);
    }

    private ParkingSpotRejectionAppliedEvent appliedRejection(UUID spot, String source, Instant at) {
        return new ParkingSpotRejectionAppliedEvent(
                UUID.randomUUID(), spot, UUID.randomUUID(), source, "MANUAL_MODERATOR_REJECTION", at);
    }

    @Test
    void aiRejectionCountsAsRejected() {
        service.handleParkingSpotRejectionApplied(appliedRejection(UUID.randomUUID(), "AI", NOW));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
    }

    @Test
    void moderatorDecisionAndItsAppliedRejectionCountOnceInEitherOrder() {
        UUID first = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorDecision(first, NOW.minusSeconds(5)));
        service.handleParkingSpotRejectionApplied(appliedRejection(first, "MODERATOR", NOW.minusSeconds(4)));
        UUID second = UUID.randomUUID();
        service.handleParkingSpotRejectionApplied(appliedRejection(second, "MODERATOR", NOW.minusSeconds(2)));
        service.handleParkingSpotRejectedByModerator(moderatorDecision(second, NOW.minusSeconds(3)));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(2);
        assertThat(events.all).extracting(AnalyticsEvent::relatedEntityId).containsExactlyInAnyOrder(first, second);
    }

    @Test
    void ignoredModeratorDecisionIsNotCountedOnceAppliedRejectionsArePublished() {
        service.handleParkingSpotRejectionApplied(appliedRejection(UUID.randomUUID(), "AI", NOW.minusSeconds(3600)));

        UUID ignored = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorDecision(ignored, NOW));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
        assertThat(events.all).extracting(AnalyticsEvent::relatedEntityId).doesNotContain(ignored);
    }

    @Test
    void redeliveredRejectionEventsCountNothingMore() {
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent rejection = appliedRejection(spot, "MODERATOR", NOW);
        ParkingSpotRejectedByModeratorEvent decision = moderatorDecision(spot, NOW.minusSeconds(1));

        service.handleParkingSpotRejectionApplied(rejection);
        service.handleParkingSpotRejectionApplied(rejection);
        service.handleParkingSpotRejectedByModerator(decision);
        service.handleParkingSpotRejectedByModerator(decision);

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
    }

    @Test
    void aRedeliveryAfterTheInboxExpiredDoesNotCountTheSpotAgain() {
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent rejection = appliedRejection(spot, "MODERATOR", NOW);
        service.handleParkingSpotRejectionApplied(rejection);

        inbox.expireAll();
        service.handleParkingSpotRejectionApplied(rejection); // dead-letter redrive after 30 days
        service.handleParkingSpotRejectedByModerator(moderatorDecision(spot, NOW.minusSeconds(1)));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
    }

    @Test
    void twoModeratorDecisionsOnOneSpotCountOnce() {
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorDecision(spot, NOW.minusSeconds(5)));
        service.handleParkingSpotRejectedByModerator(moderatorDecision(spot, NOW));

        assertThat(service.getOverview().totalParkingRejected()).isEqualTo(1);
    }

    private static String key(UUID userId, AnalyticsMetricType type) {
        return userId + "|" + type;
    }

    private static final class FakeMilestones implements ProducerMilestoneRepository {
        private final Map<String, Instant> first = new HashMap<>();

        @Override
        public Optional<Instant> firstSeen(String milestone) {
            return Optional.ofNullable(first.get(milestone));
        }

        @Override
        public void recordSeen(String milestone, Instant occurredAt, Instant now) {
            first.merge(milestone, occurredAt, (a, b) -> a.isBefore(b) ? a : b);
        }
    }

    // --- Fakes -----------------------------------------------------------

    private static final class FakeAnalyticsEventRepository implements AnalyticsEventRepository {
        private final List<AnalyticsEvent> all = new ArrayList<>();

        @Override
        public AnalyticsEvent save(AnalyticsEvent event) {
            all.add(event);
            return event;
        }
    }

    private static final class FakeDailyRepository implements DailyAnalyticsSnapshotRepository {
        private final Map<String, DailyAnalyticsSnapshot> byKey = new HashMap<>();

        @Override
        public DailyAnalyticsSnapshot save(DailyAnalyticsSnapshot snapshot) {
            byKey.put(snapshot.snapshotDate() + "|" + snapshot.metricType(), snapshot);
            return snapshot;
        }

        @Override
        public Optional<DailyAnalyticsSnapshot> findByDateAndMetricType(LocalDate date, AnalyticsMetricType type) {
            return Optional.ofNullable(byKey.get(date + "|" + type));
        }

        @Override
        public List<DailyAnalyticsSnapshot> findBetween(LocalDate from, LocalDate to) {
            return byKey.values().stream()
                    .filter(row -> !row.snapshotDate().isBefore(from) && !row.snapshotDate().isAfter(to))
                    .sorted(java.util.Comparator.comparing(DailyAnalyticsSnapshot::snapshotDate))
                    .toList();
        }

        @Override
        public List<com.parkio.analytics.domain.AnalyticsMetric> totalsByMetricType() {
            Map<AnalyticsMetricType, long[]> totals = new HashMap<>();
            for (DailyAnalyticsSnapshot row : byKey.values()) {
                long[] sum = totals.computeIfAbsent(row.metricType(), type -> new long[2]);
                sum[0] += row.eventCount();
                sum[1] += row.sumValue();
            }
            return totals.entrySet().stream()
                    .map(e -> new com.parkio.analytics.domain.AnalyticsMetric(e.getKey(), e.getValue()[0], e.getValue()[1]))
                    .toList();
        }
    }

    private static final class FakeUserRepository implements UserAnalyticsSnapshotRepository {
        private final Map<String, UserAnalyticsSnapshot> byKey = new HashMap<>();

        @Override
        public UserAnalyticsSnapshot save(UserAnalyticsSnapshot snapshot) {
            byKey.put(snapshot.userId() + "|" + snapshot.metricType(), snapshot);
            return snapshot;
        }

        @Override
        public Optional<UserAnalyticsSnapshot> findByUserIdAndMetricType(UUID userId, AnalyticsMetricType type) {
            return Optional.ofNullable(byKey.get(userId + "|" + type));
        }

        @Override
        public List<UserAnalyticsSnapshot> findByUserId(UUID userId) {
            return byKey.values().stream().filter(s -> s.userId().equals(userId)).toList();
        }
    }

    private static final class FakeParkingRepository implements ParkingAnalyticsSnapshotRepository {
        private final Map<AnalyticsMetricType, ParkingAnalyticsSnapshot> byType = new HashMap<>();

        @Override
        public ParkingAnalyticsSnapshot save(ParkingAnalyticsSnapshot snapshot) {
            byType.put(snapshot.metricType(), snapshot);
            return snapshot;
        }

        @Override
        public Optional<ParkingAnalyticsSnapshot> findByMetricType(AnalyticsMetricType type) {
            return Optional.ofNullable(byType.get(type));
        }

        @Override
        public List<ParkingAnalyticsSnapshot> findAll() {
            return new ArrayList<>(byType.values());
        }
    }

    private static final class FakeInboxRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }

        /** Inbox rows are deleted after the retention period. */
        void expireAll() {
            claimed.clear();
        }
    }
}
