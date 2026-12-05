package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.ReviewFailureReemissionApplicationService.BatchResult;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ReviewFailureReemissionSource;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.event.ParkingEvent;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The one-time re-emission of {@code ParkingSpotReviewFailed} for spots already failed (#814). */
class ReviewFailureReemissionApplicationServiceTest {

    private static final Instant CREATED = Instant.parse("2026-11-20T08:00:00Z");
    private static final Instant FAILED = Instant.parse("2026-11-21T08:00:00Z");
    private static final ModerationPolicy POLICY = new ModerationPolicy(
            Duration.ofMinutes(10), Duration.ofMinutes(2), Duration.ofMinutes(1), 3,
            Duration.ofMinutes(15), Duration.ofMinutes(30));

    private FakeSource source;
    private ParkingSpotRepository spots;
    private RecordingOutbox outbox;
    private ReviewFailureReemissionApplicationService service;

    @BeforeEach
    void setUp() {
        source = new FakeSource();
        spots = mock(ParkingSpotRepository.class);
        outbox = new RecordingOutbox();
        service = new ReviewFailureReemissionApplicationService(source, spots, outbox);
    }

    @Test
    void reEmitsAFailedSpotWithItsRecordedFailure() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), new ReviewFailureReemissionSource.ReviewFailure(
                ParkingSpotStatus.PENDING_REVIEW, ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION,
                FAILED));

        BatchResult result = service.reemitBatch(null, 10, false);

        assertThat(result.emitted()).isEqualTo(1);
        assertThat(result.lastSpotId()).isEqualTo(spot.id());
        assertThat(outbox.events).singleElement().isInstanceOfSatisfying(ParkingSpotReviewFailedEvent.class, event -> {
            assertThat(event.eventId()).isEqualTo(ParkingSpotReviewFailedEvent.reemissionEventId(spot.id()));
            assertThat(event.parkingSpotId()).isEqualTo(spot.id());
            assertThat(event.ownerUserId()).isEqualTo(spot.ownerUserId());
            assertThat(event.mediaId()).isEqualTo(spot.mediaId());
            assertThat(event.previousStatus()).isEqualTo(ParkingSpotStatus.PENDING_REVIEW);
            assertThat(event.reason()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
            assertThat(event.occurredAt()).isEqualTo(FAILED);
        });
    }

    @Test
    void aSecondRunAppendsNothingNew() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), recordedFailure());
        service.reemitBatch(null, 10, false);
        source.outboxEventIds.add(outbox.events.get(0).eventId());

        BatchResult again = service.reemitBatch(null, 10, false);

        assertThat(again.alreadyInOutbox()).isEqualTo(1);
        assertThat(again.emitted()).isZero();
        assertThat(outbox.events).hasSize(1);
    }

    /**
     * Another run committed the spot's event while this one waited for the spot's lock. The
     * outbox is checked under the lock, so this run skips the spot instead of appending it again.
     */
    @Test
    void aRunThatWaitedForTheSpotsLockSeesTheEventTheOtherRunCommitted() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), recordedFailure());
        source.whileWaitingForLock =
                spotId -> source.outboxEventIds.add(ParkingSpotReviewFailedEvent.reemissionEventId(spotId));

        BatchResult result = service.reemitBatch(null, 10, false);

        assertThat(result.alreadyInOutbox()).isEqualTo(1);
        assertThat(result.emitted()).isZero();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void theReEmittedEventIdIsTheSameOnEveryRun() {
        UUID spotId = UUID.randomUUID();

        assertThat(ParkingSpotReviewFailedEvent.reemissionEventId(spotId))
                .isEqualTo(ParkingSpotReviewFailedEvent.reemissionEventId(spotId))
                .isNotEqualTo(ParkingSpotReviewFailedEvent.reemissionEventId(UUID.randomUUID()));
    }

    @Test
    void aDryRunCountsButAppendsNothing() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), recordedFailure());

        BatchResult result = service.reemitBatch(null, 10, true);

        assertThat(result.emitted()).isEqualTo(1);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aSpotWithoutAFailureInItsHistoryIsReportedNotReEmitted() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), null);

        BatchResult result = service.reemitBatch(null, 10, false);

        assertThat(result.withoutHistory()).isEqualTo(1);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aSpotThatIsNoLongerEligibleUnderItsLockIsSkipped() {
        ParkingSpot spot = failedSpot();
        source.failed(spot.id(), recordedFailure());
        source.ineligible.add(spot.id());

        BatchResult result = service.reemitBatch(null, 10, false);

        assertThat(result.noLongerEligible()).isEqualTo(1);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void aBatchStartsAfterTheLastSpotOfThePreviousOne() {
        ParkingSpot first = failedSpot();
        ParkingSpot second = failedSpot();
        source.failed(first.id(), recordedFailure());
        source.failed(second.id(), recordedFailure());
        UUID lower = first.id().compareTo(second.id()) < 0 ? first.id() : second.id();
        UUID higher = lower.equals(first.id()) ? second.id() : first.id();

        BatchResult one = service.reemitBatch(null, 1, false);
        BatchResult two = service.reemitBatch(one.lastSpotId(), 1, false);
        BatchResult three = service.reemitBatch(two.lastSpotId(), 1, false);

        assertThat(one.lastSpotId()).isEqualTo(lower);
        assertThat(two.lastSpotId()).isEqualTo(higher);
        assertThat(three.scanned()).isZero();
        assertThat(three.lastSpotId()).isNull();
        assertThat(outbox.events).extracting(event -> ((ParkingSpotReviewFailedEvent) event).parkingSpotId())
                .containsExactly(lower, higher);
    }

    private static ReviewFailureReemissionSource.ReviewFailure recordedFailure() {
        return new ReviewFailureReemissionSource.ReviewFailure(
                ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED, FAILED);
    }

    private ParkingSpot failedSpot() {
        ParkingSpot spot = ParkingSpot.create(
                UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0, null, null,
                false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), CREATED, POLICY);
        spot.markReviewFailed(FAILED);
        when(spots.findById(spot.id())).thenReturn(Optional.of(spot));
        return spot;
    }

    /** REVIEW_FAILED spots by id, with their recorded failure ({@code null}: no history row). */
    private static final class FakeSource implements ReviewFailureReemissionSource {
        private final Map<UUID, ReviewFailure> failures = new HashMap<>();
        private final Set<UUID> ineligible = new HashSet<>();
        private final Set<UUID> outboxEventIds = new HashSet<>();
        /** Runs while the spot's lock is awaited: another transaction committing meanwhile. */
        private Consumer<UUID> whileWaitingForLock = spotId -> { };

        void failed(UUID spotId, ReviewFailure failure) {
            failures.put(spotId, failure);
        }

        @Override
        public List<UUID> findReviewFailedSpotsAfter(UUID afterId, int limit) {
            return failures.keySet().stream()
                    .filter(id -> afterId == null || id.compareTo(afterId) > 0)
                    .sorted()
                    .limit(limit)
                    .toList();
        }

        @Override
        public boolean lockIfStillEligible(UUID spotId) {
            whileWaitingForLock.accept(spotId);
            return failures.containsKey(spotId) && !ineligible.contains(spotId);
        }

        @Override
        public Optional<ReviewFailure> findLatestReviewFailure(UUID spotId) {
            return Optional.ofNullable(failures.get(spotId));
        }

        @Override
        public boolean isInOutbox(UUID eventId) {
            return outboxEventIds.contains(eventId);
        }

        @Override
        public long countReviewFailedSpotsOfErasedOwners() {
            return 0;
        }
    }

    private static final class RecordingOutbox implements OutboxEventAppender {
        private final List<ParkingEvent> events = new ArrayList<>();

        @Override
        public void append(ParkingEvent event) {
            events.add(event);
        }
    }
}
