package com.parkio.analytics.application;

import com.parkio.analytics.application.event.NotificationCreatedEvent;
import com.parkio.analytics.application.event.ParkingHistoryDeletedEvent;
import com.parkio.analytics.application.event.ParkingHistoryDeletionScope;
import com.parkio.analytics.application.event.ParkingSessionCancelledEvent;
import com.parkio.analytics.application.event.ParkingSessionCompletedEvent;
import com.parkio.analytics.application.event.ParkingSessionStartedEvent;
import com.parkio.analytics.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.analytics.application.event.ParkingSpotClaimedEvent;
import com.parkio.analytics.application.event.ParkingSpotCreatedEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectedEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.analytics.application.event.ParkingSpotVerifiedEvent;
import com.parkio.analytics.application.event.PointsDeductedEvent;
import com.parkio.analytics.application.event.PointsEarnedEvent;
import com.parkio.analytics.application.event.UserLevelChangedEvent;
import com.parkio.analytics.application.port.AnalyticsEventRepository;
import com.parkio.analytics.application.port.AnalyticsOwnerFence;
import com.parkio.analytics.application.port.DailyAnalyticsSnapshotRepository;
import com.parkio.analytics.application.port.DailyPointsRefundRepository;
import com.parkio.analytics.application.port.InboxEventRepository;
import com.parkio.analytics.application.port.ParkingAnalyticsSnapshotRepository;
import com.parkio.analytics.application.port.ProducerMilestoneRepository;
import com.parkio.analytics.application.port.SpotRejectionCountRepository;
import com.parkio.analytics.application.port.UserAnalyticsSnapshotRepository;
import com.parkio.analytics.application.result.OverviewView;
import com.parkio.analytics.domain.AnalyticsEvent;
import com.parkio.analytics.domain.AnalyticsMetric;
import com.parkio.analytics.domain.AnalyticsMetricType;
import com.parkio.analytics.domain.DailyAnalyticsSnapshot;
import com.parkio.analytics.domain.DailyPointsRefunds;
import com.parkio.analytics.domain.ParkingAnalyticsSnapshot;
import com.parkio.analytics.domain.UserAnalyticsSnapshot;
import com.parkio.analytics.domain.exception.AnalyticsErrorCode;
import com.parkio.analytics.domain.exception.AnalyticsException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Analytics use cases: idempotently ingesting upstream events into a raw audit log
 * plus rolling snapshots (daily / per-user / parking-funnel), and serving KPI reads.
 * Depends only on domain types and ports (ai-context/01).
 *
 * <p>Analytics is <strong>projection-only</strong> (ai-context/03): it never modifies
 * source business data and owns no business decisions. Raw events are kept 45 days after they were
 * stored: their unique source event id refuses a replay once the inbox row is gone.
 */
@Service
@Transactional
public class AnalyticsApplicationService {

    private static final String VERIFIED_AVAILABLE = "AVAILABLE";
    /** Days of daily rows returned without a range, and the longest range a caller may ask for. */
    static final int DAILY_WINDOW_DAYS = 366;

    private final AnalyticsEventRepository analyticsEvents;
    private final DailyAnalyticsSnapshotRepository dailySnapshots;
    private final UserAnalyticsSnapshotRepository userSnapshots;
    private final ParkingAnalyticsSnapshotRepository parkingSnapshots;
    private final InboxEventRepository inbox;
    private final AnalyticsOwnerFence ownerFence;
    private final ProducerMilestoneRepository producerMilestones;
    private final SpotRejectionCountRepository spotRejectionCounts;
    private final DailyPointsRefundRepository pointsRefunds;
    private final Clock clock;

    public AnalyticsApplicationService(AnalyticsEventRepository analyticsEvents,
                                       DailyAnalyticsSnapshotRepository dailySnapshots,
                                       UserAnalyticsSnapshotRepository userSnapshots,
                                       ParkingAnalyticsSnapshotRepository parkingSnapshots,
                                       InboxEventRepository inbox,
                                       AnalyticsOwnerFence ownerFence,
                                       ProducerMilestoneRepository producerMilestones,
                                       SpotRejectionCountRepository spotRejectionCounts,
                                       DailyPointsRefundRepository pointsRefunds,
                                       Clock clock) {
        this.analyticsEvents = analyticsEvents;
        this.dailySnapshots = dailySnapshots;
        this.userSnapshots = userSnapshots;
        this.parkingSnapshots = parkingSnapshots;
        this.inbox = inbox;
        this.ownerFence = ownerFence;
        this.producerMilestones = producerMilestones;
        this.spotRejectionCounts = spotRejectionCounts;
        this.pointsRefunds = pointsRefunds;
        this.clock = clock;
    }

    // --- Event handlers (invoked directly for now; a Kafka consumer will call them) ---

    public void handleParkingSpotCreated(ParkingSpotCreatedEvent event) {
        ingest(event.eventId(), AnalyticsMetricType.PARKING_CREATED, event.ownerUserId(),
                event.parkingSpotId(), 0, event.occurredAt(), "ParkingSpotCreated");
    }

    /**
     * Counts a confirmation that the spot is available. parking-service publishes the same
     * event type for an "illegal or risky" report, which is a complaint, not a verification.
     */
    public void handleParkingSpotVerified(ParkingSpotVerifiedEvent event) {
        if (event.result() != null && !VERIFIED_AVAILABLE.equals(event.result())) {
            inbox.tryClaim(event.eventId(), "ParkingSpotVerified", clock.instant());
            return;
        }
        ingest(event.eventId(), AnalyticsMetricType.PARKING_VERIFIED, event.actorUserId(),
                event.parkingSpotId(), 0, event.occurredAt(), "ParkingSpotVerified");
    }

    public void handleParkingSpotClaimed(ParkingSpotClaimedEvent event) {
        ingest(event.eventId(), AnalyticsMetricType.PARKING_CLAIMED, event.actorUserId(),
                event.parkingSpotId(), 0, event.occurredAt(), "ParkingSpotClaimed");
    }

    public void handleParkingSpotRejected(ParkingSpotRejectedEvent event) {
        ingest(event.eventId(), AnalyticsMetricType.PARKING_REJECTED, event.ownerUserId(),
                event.parkingSpotId(), 0, event.occurredAt(), "ParkingSpotRejected");
    }

    /**
     * A moderator's REJECT or MARK_RISKY decision. parking-service may ignore it (spot already
     * closed, review failed, stale decision), so it counts as a rejection only while
     * parking-service is not yet known to publish {@code ParkingSpotRejectionApplied}.
     */
    public void handleParkingSpotRejectedByModerator(ParkingSpotRejectedByModeratorEvent event) {
        if (!inbox.tryClaim(event.eventId(), "ParkingSpotRejectedByModerator", clock.instant())) {
            return;
        }
        Instant occurredAt = event.occurredAt() != null ? event.occurredAt() : clock.instant();
        boolean producerRunning = producerMilestones.firstSeen(ParkingSpotRejectionAppliedEvent.TYPE)
                .map(first -> !occurredAt.isBefore(first))
                .orElse(false);
        if (!producerRunning) {
            countSpotRejection(event.eventId(), event.ownerUserId(), event.parkingSpotId(), occurredAt);
        }
    }

    /** A rejection that ended a spot, by the AI gate or by a moderator. */
    public void handleParkingSpotRejectionApplied(ParkingSpotRejectionAppliedEvent event) {
        if (!inbox.tryClaim(event.eventId(), ParkingSpotRejectionAppliedEvent.TYPE, clock.instant())) {
            return;
        }
        Instant occurredAt = event.occurredAt() != null ? event.occurredAt() : clock.instant();
        producerMilestones.recordSeen(ParkingSpotRejectionAppliedEvent.TYPE, occurredAt, clock.instant());
        countSpotRejection(event.eventId(), event.ownerUserId(), event.parkingSpotId(), occurredAt);
    }

    /** One rejection per spot, whichever of the two events counts it first. */
    private void countSpotRejection(UUID sourceEventId, UUID ownerUserId, UUID spotId, Instant occurredAt) {
        if (spotId != null && !spotRejectionCounts.claim(spotId, clock.instant())) {
            return;
        }
        record(sourceEventId, AnalyticsMetricType.PARKING_REJECTED, ownerUserId, spotId, 0, occurredAt);
    }

    /** Points given back after an accepted appeal or an undone claim are a refund, not earned points. */
    public void handlePointsEarned(PointsEarnedEvent event) {
        if (event.isRefund()) {
            countRefund(event.eventId(), "PointsEarned", AnalyticsMetricType.POINTS_PENALTY_REFUNDED,
                    event.userId(), event.points(), event.occurredAt());
            return;
        }
        ingest(event.eventId(), AnalyticsMetricType.POINTS_EARNED, event.userId(),
                null, event.points(), event.occurredAt(), "PointsEarned");
    }

    /** Deductions are not projected; only one that takes back a reward is counted, as a reversal. */
    public void handlePointsDeducted(PointsDeductedEvent event) {
        if (!event.isRefund()) {
            return;
        }
        countRefund(event.eventId(), PointsDeductedEvent.TYPE, AnalyticsMetricType.POINTS_REWARD_REVERSED,
                event.userId(), event.points(), event.occurredAt());
    }

    /**
     * Takes the undone claim out of the claim count of the UTC day it was made, never below zero. The raw
     * row keeps the event id after the inbox row is gone, so a late replay cannot take a second claim out.
     */
    public void handleParkingSpotClaimUndone(ParkingSpotClaimUndoneEvent event) {
        if (!inbox.tryClaim(event.eventId(), ParkingSpotClaimUndoneEvent.TYPE, clock.instant())) {
            return;
        }
        UUID claimer = event.claimerUserId();
        if (claimer != null && !ownerFence.admitWrite(claimer)) {
            return;
        }
        Instant now = clock.instant();
        Instant occurredAt = event.occurredAt() != null ? event.occurredAt() : now;
        Instant claimedAt = event.claimedAt() != null ? event.claimedAt() : occurredAt;
        analyticsEvents.save(AnalyticsEvent.record(event.eventId(), AnalyticsMetricType.PARKING_CLAIM_UNDONE,
                claimer, event.spotId(), 0, occurredAt, now));

        LocalDate day = claimedAt.atZone(ZoneOffset.UTC).toLocalDate();
        dailySnapshots.findByDateAndMetricType(day, AnalyticsMetricType.PARKING_CLAIMED)
                .filter(daily -> daily.removeOne(now))
                .ifPresent(dailySnapshots::save);
        parkingSnapshots.findByMetricType(AnalyticsMetricType.PARKING_CLAIMED)
                .filter(parking -> parking.removeOne(now))
                .ifPresent(parkingSnapshots::save);
        if (claimer != null) {
            userSnapshots.findByUserIdAndMetricType(claimer, AnalyticsMetricType.PARKING_CLAIMED)
                    .filter(user -> user.removeOne(now))
                    .ifPresent(userSnapshots::save);
        }
    }

    private void countRefund(UUID eventId, String eventType, AnalyticsMetricType kind, UUID userId,
                             long points, Instant occurredAt) {
        if (!inbox.tryClaim(eventId, eventType, clock.instant())) {
            return;
        }
        if (userId != null && !ownerFence.admitWrite(userId)) {
            return;
        }
        Instant now = clock.instant();
        Instant at = occurredAt != null ? occurredAt : now;
        analyticsEvents.save(AnalyticsEvent.record(eventId, kind, userId, null, points, at, now));
        LocalDate day = at.atZone(ZoneOffset.UTC).toLocalDate();
        if (kind == AnalyticsMetricType.POINTS_PENALTY_REFUNDED) {
            pointsRefunds.addPenaltyRefund(day, points, now);
        } else {
            pointsRefunds.addRewardReversal(day, points, now);
        }
    }

    /** Older gamification images published level decreases under this type too; they are not level-ups. */
    public void handleUserLevelChanged(UserLevelChangedEvent event) {
        if (event.newLevel() <= event.previousLevel()) {
            inbox.tryClaim(event.eventId(), "UserLevelChanged", clock.instant());
            return;
        }
        ingest(event.eventId(), AnalyticsMetricType.LEVEL_UP, event.userId(),
                null, 0, event.occurredAt(), "UserLevelChanged");
    }

    public void handleNotificationCreated(NotificationCreatedEvent event) {
        ingest(event.eventId(), AnalyticsMetricType.NOTIFICATION_CREATED, event.userId(),
                event.notificationId(), 0, event.occurredAt(), "NotificationCreated");
    }

    /**
     * Projects an authoritative ParkingSessionStarted fact. COMMUNITY starts use a
     * distinct metric from {@link #handleParkingSpotClaimed} so a community claim does
     * not double-count session-start vs spot-claim funnels.
     */
    public void handleParkingSessionStarted(ParkingSessionStartedEvent event) {
        AnalyticsMetricType metric = ParkingSessionLifecycleMapper.startedMetric(event.source());
        ingest(event.eventId(), metric, event.userId(), event.sessionId(), 0, event.occurredAt(),
                ParkingSessionLifecycleMapper.WIRE_STARTED);
    }

    public void handleParkingSessionCompleted(ParkingSessionCompletedEvent event) {
        long durationSeconds = event.sessionDurationSeconds() != null
                ? event.sessionDurationSeconds()
                : ParkingSessionLifecycleMapper.durationSeconds(event.startedAt(), event.endedAt());
        ingest(event.eventId(), AnalyticsMetricType.PARKING_SESSION_COMPLETED, event.userId(),
                event.sessionId(), durationSeconds, event.occurredAt(),
                ParkingSessionLifecycleMapper.WIRE_COMPLETED);
    }

    public void handleParkingSessionCancelled(ParkingSessionCancelledEvent event) {
        long durationSeconds =
                ParkingSessionLifecycleMapper.durationSeconds(event.startedAt(), event.endedAt());
        ingest(event.eventId(), AnalyticsMetricType.PARKING_SESSION_CANCELLED, event.userId(),
                event.sessionId(), durationSeconds, event.occurredAt(),
                ParkingSessionLifecycleMapper.WIRE_CANCELLED);
    }

    /**
     * Projects an authoritative ParkingHistoryDeleted fact. Does not reverse prior
     * session lifecycle metrics — records a deletion counter only.
     */
    public void handleParkingHistoryDeleted(ParkingHistoryDeletedEvent event) {
        UUID relatedEntityId = event.scope() == ParkingHistoryDeletionScope.SINGLE_TERMINAL_SESSION
                ? event.sessionId()
                : event.userId();
        ingest(event.eventId(), AnalyticsMetricType.PARKING_SESSION_HISTORY_DELETED, event.userId(),
                relatedEntityId, event.deletedCount(), event.occurredAt(),
                ParkingSessionLifecycleMapper.WIRE_HISTORY_DELETED);
    }

    // --- Queries ---

    @Transactional(readOnly = true)
    public OverviewView getOverview() {
        Map<AnalyticsMetricType, AnalyticsMetric> metrics = aggregateAllMetrics();
        return new OverviewView(
                metrics.get(AnalyticsMetricType.PARKING_CREATED).totalCount(),
                metrics.get(AnalyticsMetricType.PARKING_VERIFIED).totalCount(),
                metrics.get(AnalyticsMetricType.PARKING_CLAIMED).totalCount(),
                metrics.get(AnalyticsMetricType.PARKING_REJECTED).totalCount(),
                metrics.get(AnalyticsMetricType.POINTS_EARNED).totalValue(),
                metrics.get(AnalyticsMetricType.LEVEL_UP).totalCount(),
                metrics.get(AnalyticsMetricType.NOTIFICATION_CREATED).totalCount());
    }

    @Transactional(readOnly = true)
    public List<AnalyticsMetric> getMetrics() {
        Map<AnalyticsMetricType, AnalyticsMetric> metrics = aggregateAllMetrics();
        return List.of(AnalyticsMetricType.values()).stream()
                .filter(AnalyticsMetricType::isReported)
                .map(metrics::get)
                .toList();
    }

    /**
     * Daily rows from {@code from} to {@code to} (UTC days, both inclusive, either optional).
     * Without {@code to} the range ends today; without {@code from} it covers
     * {@value #DAILY_WINDOW_DAYS} days up to {@code to}.
     */
    @Transactional(readOnly = true)
    public List<DailyAnalyticsSnapshot> getDailySnapshots(LocalDate from, LocalDate to) {
        DayRange range = dayRange(from, to);
        return dailySnapshots.findBetween(range.start(), range.end());
    }

    /** Points given back and taken back per UTC day, with the same range rules as {@link #getDailySnapshots}. */
    @Transactional(readOnly = true)
    public List<DailyPointsRefunds> getDailyPointsRefunds(LocalDate from, LocalDate to) {
        DayRange range = dayRange(from, to);
        return pointsRefunds.findBetween(range.start(), range.end());
    }

    private record DayRange(LocalDate start, LocalDate end) {
    }

    private DayRange dayRange(LocalDate from, LocalDate to) {
        LocalDate end = to != null ? to : LocalDate.now(clock.withZone(ZoneOffset.UTC));
        LocalDate start = from != null ? from : end.minusDays(DAILY_WINDOW_DAYS - 1L);
        if (start.isAfter(end)) {
            throw new AnalyticsException(AnalyticsErrorCode.INVALID_REQUEST,
                    "from must not be after to", "from");
        }
        if (ChronoUnit.DAYS.between(start, end) >= DAILY_WINDOW_DAYS) {
            throw new AnalyticsException(AnalyticsErrorCode.INVALID_REQUEST,
                    "The range may cover at most " + DAILY_WINDOW_DAYS + " days", "from");
        }
        return new DayRange(start, end);
    }

    @Transactional(readOnly = true)
    public List<UserAnalyticsSnapshot> getUserAnalytics(UUID userId) {
        return userSnapshots.findByUserId(userId);
    }

    @Transactional(readOnly = true)
    public List<ParkingAnalyticsSnapshot> getParkingAnalytics() {
        return parkingSnapshots.findAll();
    }

    // --- Internals ---

    /**
     * Records the raw event and updates the daily / user / parking snapshots, then
     * marks the event processed — all in one transaction. Idempotent: a previously
     * processed {@code sourceEventId} is skipped.
     */
    private void ingest(UUID sourceEventId, AnalyticsMetricType metricType, UUID userId,
                        UUID relatedEntityId, long value, Instant occurredAt, String eventType) {
        if (!inbox.tryClaim(sourceEventId, eventType, clock.instant())) {
            return;
        }
        record(sourceEventId, metricType, userId, relatedEntityId, value, occurredAt);
    }

    private void record(UUID sourceEventId, AnalyticsMetricType metricType, UUID userId,
                        UUID relatedEntityId, long value, Instant occurredAt) {
        if (userId != null && !ownerFence.admitWrite(userId)) {
            return;
        }
        Instant now = clock.instant();

        analyticsEvents.save(AnalyticsEvent.record(sourceEventId, metricType, userId, relatedEntityId,
                value, occurredAt, now));

        LocalDate day = occurredAt.atZone(ZoneOffset.UTC).toLocalDate();
        DailyAnalyticsSnapshot daily = dailySnapshots.findByDateAndMetricType(day, metricType)
                .orElseGet(() -> DailyAnalyticsSnapshot.start(day, metricType, now));
        daily.increment(1, value, now);
        dailySnapshots.save(daily);

        if (userId != null) {
            UserAnalyticsSnapshot user = userSnapshots.findByUserIdAndMetricType(userId, metricType)
                    .orElseGet(() -> UserAnalyticsSnapshot.start(userId, metricType, now));
            user.increment(1, value, now);
            userSnapshots.save(user);
        }

        if (metricType.isParking()) {
            ParkingAnalyticsSnapshot parking = parkingSnapshots.findByMetricType(metricType)
                    .orElseGet(() -> ParkingAnalyticsSnapshot.start(metricType, now));
            parking.increment(1, value, now);
            parkingSnapshots.save(parking);
        }
    }

    /** Lifetime totals per metric type (zero-filled), summed from the daily snapshots. */
    private Map<AnalyticsMetricType, AnalyticsMetric> aggregateAllMetrics() {
        Map<AnalyticsMetricType, AnalyticsMetric> metrics = new EnumMap<>(AnalyticsMetricType.class);
        for (AnalyticsMetricType type : AnalyticsMetricType.values()) {
            if (!type.isReported()) {
                continue;
            }
            metrics.put(type, AnalyticsMetric.zero(type));
        }
        for (AnalyticsMetric total : dailySnapshots.totalsByMetricType()) {
            metrics.put(total.metricType(), total);
        }
        return metrics;
    }
}
