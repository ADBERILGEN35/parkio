package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService.BatchResult;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #814: the one-time re-emission of {@code ParkingSpotReviewFailed} against real PostgreSQL
 * (Flyway schema), with synthetic data only. Only a {@code REVIEW_FAILED} spot with a recorded
 * failure and an owner who was not erased gets one event, carrying that failure; a dry run
 * writes nothing, and a second run appends nothing new, also while a first run still holds the
 * spot's lock.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class ReviewFailureReemissionPostgresIT {

    private static final UUID SENTINEL = AccountErasureHandler.ERASED_USER_SENTINEL;
    private static final Instant FAILED_AT = Instant.parse("2026-11-21T08:00:00Z");
    private static final Instant FILLED_AT = Instant.parse("2026-11-22T10:15:00.123456Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Autowired private ReviewFailureReemissionApplicationService service;
    @Autowired private AccountErasureHandler erasure;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper objectMapper;
    @Autowired private PlatformTransactionManager transactionManager;

    /** Each test counts every REVIEW_FAILED spot, so it starts from no spots and no events. */
    @BeforeEach
    void noSpotsAndNoEvents() {
        jdbc.execute("TRUNCATE outbox_events, parking_spots CASCADE");
    }

    /**
     * Two runs at once. The second waits on the spot's row lock while the first holds it, then
     * sees the event the first committed and skips the spot, instead of appending it again and
     * failing its whole batch on {@code uq_outbox_events_event_id}.
     */
    @Test
    void aSecondRunWaitingOnTheSpotsLockSkipsTheSpotInsteadOfFailing() throws Exception {
        UUID spot = insertSpot(UUID.randomUUID(), "REVIEW_FAILED");
        insertHistory(spot, "PENDING_REVIEW", "REVIEW_FAILED",
                ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION, FAILED_AT);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        CountDownLatch firstHoldsTheLock = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<BatchResult> first = pool.submit(() -> tx.execute(status -> {
                BatchResult result = service.reemitBatch(null, 10, false);
                firstHoldsTheLock.countDown();
                awaitUninterruptibly(releaseFirst);
                return result;
            }));
            assertThat(firstHoldsTheLock.await(30, TimeUnit.SECONDS)).isTrue();
            Future<BatchResult> second = pool.submit(() -> service.reemitBatch(null, 10, false));
            // Still waiting: the first run holds the spot's lock until it commits.
            assertThatThrownBy(() -> second.get(2, TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
            releaseFirst.countDown();

            assertThat(first.get(30, TimeUnit.SECONDS).emitted()).isEqualTo(1);
            BatchResult secondRun = second.get(30, TimeUnit.SECONDS);
            assertThat(secondRun.emitted()).isZero();
            assertThat(secondRun.alreadyInOutbox()).isEqualTo(1);
            assertThat(reviewFailedRows(spot)).hasSize(1);
        } finally {
            releaseFirst.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void onlyAFailedSpotWithARecordedFailureOfAKnownOwnerIsReEmittedOnce() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID failed = insertSpot(owner, "REVIEW_FAILED");
        insertHistory(failed, "PENDING_VALIDATION", "PENDING_REVIEW", "AI_UNCERTAIN", FAILED_AT.minusSeconds(3600));
        insertHistory(failed, "PENDING_REVIEW", "REVIEW_FAILED",
                ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION, FAILED_AT);
        UUID erasedOwners = insertSpot(SENTINEL, "REVIEW_FAILED");
        insertHistory(erasedOwners, "PENDING_REVIEW", "REVIEW_FAILED", "OWNER_ERASED", FAILED_AT);
        UUID withoutHistory = insertSpot(UUID.randomUUID(), "REVIEW_FAILED");
        UUID active = insertSpot(UUID.randomUUID(), "ACTIVE");

        ReviewFailureReemissionRunner.Report dryRun = new ReviewFailureReemissionRunner(service, ReviewFailureReemissionRunner.Mode.REVIEW_FAILED, true, 1, 100, null).reemit();

        assertThat(dryRun.emitted()).isEqualTo(1);
        assertThat(dryRun.withoutHistory()).isEqualTo(1);
        assertThat(dryRun.erasedOwnerSpots()).isEqualTo(1);
        assertThat(dryRun.complete()).isTrue();
        assertThat(reviewFailedRows(failed, erasedOwners, withoutHistory, active)).isEmpty();

        ReviewFailureReemissionRunner.Report execution = new ReviewFailureReemissionRunner(service, ReviewFailureReemissionRunner.Mode.REVIEW_FAILED, false, 1, 100, null).reemit();

        assertThat(execution.emitted()).isEqualTo(1);
        assertThat(execution.batches()).isEqualTo(3);
        List<Map<String, Object>> rows = reviewFailedRows(failed, erasedOwners, withoutHistory, active);
        assertThat(rows).singleElement().satisfies(row -> {
            assertThat(row.get("aggregate_id")).isEqualTo(failed);
            assertThat(row.get("event_id")).isEqualTo(ParkingSpotReviewFailedEvent.reemissionEventId(failed));
        });
        JsonNode payload = objectMapper.readTree((String) rows.get(0).get("payload"));
        assertThat(payload.get("parkingSpotId").asText()).isEqualTo(failed.toString());
        assertThat(payload.get("ownerUserId").asText()).isEqualTo(owner.toString());
        assertThat(payload.get("previousStatus").asText()).isEqualTo("PENDING_REVIEW");
        assertThat(payload.get("reason").asText())
                .isEqualTo(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION);
        assertThat(Instant.parse(payload.get("occurredAt").asText())).isEqualTo(FAILED_AT);

        ReviewFailureReemissionRunner.Report again = new ReviewFailureReemissionRunner(service, ReviewFailureReemissionRunner.Mode.REVIEW_FAILED, false, 1, 100, null).reemit();

        assertThat(again.emitted()).isZero();
        assertThat(again.alreadyInOutbox()).isEqualTo(1);
        assertThat(reviewFailedRows(failed, erasedOwners, withoutHistory, active)).hasSize(1);
    }

    // --- ERASED_OWNER_SPOTS: the spots the erasure sentinel owns (#841) ---

    /**
     * Every spot the sentinel owns after a real erasure gets one {@code OWNER_ERASED} event: the
     * spot in review and the published spot the erasure ended (at their {@code OWNER_ERASED}
     * history row), and the spots that had already failed or been filled before the owner was
     * erased (at the history row that ended them). A spot without such a row is reported. Another
     * owner's failed spot is left to the #814 mode, which in turn still leaves the sentinel's spots
     * out. A dry run writes nothing; a second run appends nothing new.
     */
    @Test
    void theErasedOwnerSpotsModeReEmitsEverySpotTheSentinelOwnsOnceAsOwnerErased() throws Exception {
        UUID owner = UUID.randomUUID();
        Instant lastUpdate = Instant.now().minus(Duration.ofMinutes(30)).truncatedTo(ChronoUnit.MICROS);
        UUID inReview = insertOwnedSpot(owner, "PENDING_REVIEW", lastUpdate, null);
        UUID published = insertOwnedSpot(owner, "ACTIVE", lastUpdate, lastUpdate.plus(Duration.ofHours(2)));
        UUID failedBefore = insertOwnedSpot(owner, "REVIEW_FAILED", lastUpdate, null);
        insertHistory(failedBefore, "PENDING_REVIEW", "REVIEW_FAILED",
                ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION, FAILED_AT);
        UUID filledBefore = insertOwnedSpot(owner, "FILLED", lastUpdate, lastUpdate.plus(Duration.ofHours(2)));
        insertHistory(filledBefore, "ACTIVE", "FILLED", "FILLED_REPORTS", FILLED_AT);
        UUID withoutHistory = insertOwnedSpot(owner, "EXPIRED", lastUpdate, lastUpdate);
        UUID bystander = insertSpot(UUID.randomUUID(), "REVIEW_FAILED");
        insertHistory(bystander, "PENDING_REVIEW", "REVIEW_FAILED",
                ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION, FAILED_AT);
        erasure.handle(erasureRequest(owner));
        UUID[] sentinelSpots = {inReview, published, failedBefore, filledBefore, withoutHistory};

        ReviewFailureReemissionRunner.Report dryRun = erasedOwnerRunner(true).reemit();

        assertThat(dryRun.scanned()).isEqualTo(5);
        assertThat(dryRun.emitted()).isEqualTo(4);
        assertThat(dryRun.withoutHistory()).isEqualTo(1);
        assertThat(dryRun.complete()).isTrue();
        assertThat(dryRun.failed()).isFalse();
        assertThat(reviewFailedRows(sentinelSpots)).isEmpty();

        ReviewFailureReemissionRunner.Report execution = erasedOwnerRunner(false).reemit();

        assertThat(execution.emitted()).isEqualTo(4);
        assertThat(execution.withoutHistory()).isEqualTo(1);
        assertThat(execution.batches()).isEqualTo(3);
        Map<UUID, JsonNode> events = eventsBySpot(reviewFailedRows(sentinelSpots));
        assertThat(events).containsOnlyKeys(inReview, published, failedBefore, filledBefore);
        assertOwnerErasedEvent(events.get(inReview), "PENDING_REVIEW", ownerErasedAt(inReview));
        assertOwnerErasedEvent(events.get(published), "ACTIVE", ownerErasedAt(published));
        assertOwnerErasedEvent(events.get(failedBefore), "PENDING_REVIEW", FAILED_AT);
        assertOwnerErasedEvent(events.get(filledBefore), "ACTIVE", FILLED_AT);
        // The erasure's own row is one microsecond after the spot's last update (#837).
        assertThat(ownerErasedAt(inReview)).isEqualTo(lastUpdate.plus(1, ChronoUnit.MICROS));
        assertThat(reviewFailedRows(sentinelSpots)).allSatisfy(row -> {
            UUID spot = (UUID) row.get("aggregate_id");
            assertThat(row.get("event_id")).isEqualTo(ParkingSpotReviewFailedEvent.ownerErasedReemissionEventId(spot));
            assertThat((String) row.get("payload")).doesNotContain(owner.toString());
        });
        assertThat(reviewFailedRows(bystander)).isEmpty();

        ReviewFailureReemissionRunner.Report again = erasedOwnerRunner(false).reemit();

        assertThat(again.emitted()).isZero();
        assertThat(again.alreadyInOutbox()).isEqualTo(4);
        assertThat(reviewFailedRows(sentinelSpots)).hasSize(4);

        // The #814 mode still leaves the sentinel's spots out and reports the failed ones.
        ReviewFailureReemissionRunner.Report reviewFailedMode = new ReviewFailureReemissionRunner(
                service, ReviewFailureReemissionRunner.Mode.REVIEW_FAILED, true, 200, 50, null).reemit();
        assertThat(reviewFailedMode.scanned()).isEqualTo(1);
        assertThat(reviewFailedMode.erasedOwnerSpots()).isEqualTo(2);
    }

    /**
     * #816 / #837 rule: nothing written or published for an erased owner may carry the erased
     * user's id or the time of the erasure (the tombstone keeps both and is never purged). The
     * re-emitted events carry the sentinel and the times the spots' history already had, from
     * before the erasure; the re-emission changes no spot or history row.
     */
    @Test
    void nothingTheErasedOwnerReemissionPublishesCarriesTheErasedUserOrTheTimeOfTheErasure() throws Exception {
        UUID owner = UUID.randomUUID();
        Instant lastUpdate = Instant.now().minus(Duration.ofMinutes(30)).truncatedTo(ChronoUnit.MICROS);
        UUID inReview = insertOwnedSpot(owner, "PENDING_REVIEW", lastUpdate, null);
        UUID published = insertOwnedSpot(owner, "ACTIVE", lastUpdate, lastUpdate.plus(Duration.ofHours(2)));
        erasure.handle(erasureRequest(owner));
        Instant erasedAt = jdbc.queryForObject("SELECT erased_at FROM erased_user_tombstones WHERE auth_user_id = ?",
                Timestamp.class, owner).toInstant();
        List<Map<String, Object>> spotsBefore = spotAndHistoryRows(inReview, published);

        erasedOwnerRunner(false).reemit();

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT aggregate_id, payload, occurred_at, created_at FROM outbox_events WHERE event_type = ?",
                ParkingSpotReviewFailedEvent.TYPE);
        assertThat(rows).hasSize(2).allSatisfy(row -> {
            String payload = (String) row.get("payload");
            JsonNode event = json(payload);
            Instant occurredAt = Instant.parse(event.get("occurredAt").asText());
            assertThat(event.get("ownerUserId").asText()).isEqualTo(SENTINEL.toString());
            assertThat(payload).doesNotContain(owner.toString()).doesNotContain(erasedAt.toString());
            assertThat(occurredAt).isNotEqualTo(erasedAt).isBefore(erasedAt.minus(Duration.ofMinutes(1)));
            assertThat(((Timestamp) row.get("occurred_at")).toInstant()).isEqualTo(occurredAt);
            // The outbox row is stamped when the operator runs the re-emission, not at the erasure.
            assertThat(((Timestamp) row.get("created_at")).toInstant()).isNotEqualTo(erasedAt);
        });
        assertThat(spotAndHistoryRows(inReview, published)).isEqualTo(spotsBefore);
    }

    /** Two runs at once, as for #814: the second waits on the spot's lock, then skips it. */
    @Test
    void aSecondErasedOwnerRunWaitingOnTheSpotsLockSkipsTheSpotInsteadOfFailing() throws Exception {
        UUID spot = insertSpot(SENTINEL, "REVIEW_FAILED");
        insertHistory(spot, "PENDING_REVIEW", "REVIEW_FAILED", "OWNER_ERASED", FAILED_AT);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        CountDownLatch firstHoldsTheLock = new CountDownLatch(1);
        CountDownLatch releaseFirst = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<BatchResult> first = pool.submit(() -> tx.execute(status -> {
                BatchResult result = service.reemitErasedOwnerBatch(null, 10, false);
                firstHoldsTheLock.countDown();
                awaitUninterruptibly(releaseFirst);
                return result;
            }));
            assertThat(firstHoldsTheLock.await(30, TimeUnit.SECONDS)).isTrue();
            Future<BatchResult> second = pool.submit(() -> service.reemitErasedOwnerBatch(null, 10, false));
            assertThatThrownBy(() -> second.get(2, TimeUnit.SECONDS)).isInstanceOf(TimeoutException.class);
            releaseFirst.countDown();

            assertThat(first.get(30, TimeUnit.SECONDS).emitted()).isEqualTo(1);
            BatchResult secondRun = second.get(30, TimeUnit.SECONDS);
            assertThat(secondRun.emitted()).isZero();
            assertThat(secondRun.alreadyInOutbox()).isEqualTo(1);
            assertThat(reviewFailedRows(spot)).hasSize(1);
        } finally {
            releaseFirst.countDown();
            pool.shutdownNow();
        }
    }

    /**
     * More sentinel spots than one run's cap (batch size x max batches). A run that stops at the cap
     * says where it stopped ({@code lastSpotId}). Run again from the first spot, it walks only the
     * spots already sent and stops at the same place; started after that spot, it goes on to the
     * rest, until a run comes back complete.
     */
    @Test
    void aRunStoppedByItsCapGoesOnFromItsLastSpotIdWhenStartedAfterIt() {
        List<UUID> spots = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            UUID spot = insertSpot(SENTINEL, "REVIEW_FAILED");
            insertHistory(spot, "PENDING_REVIEW", "REVIEW_FAILED", "OWNER_ERASED", FAILED_AT);
            spots.add(spot);
        }
        UUID[] all = spots.toArray(UUID[]::new);

        ReviewFailureReemissionRunner.Report first = cappedErasedOwnerRunner(null).reemit();

        assertThat(first.emitted()).isEqualTo(2);
        assertThat(first.complete()).isFalse();
        assertThat(first.lastSpotId()).isNotNull();
        assertThat(reviewFailedRows(all)).hasSize(2);

        ReviewFailureReemissionRunner.Report fromTheFirstSpotAgain = cappedErasedOwnerRunner(null).reemit();

        assertThat(fromTheFirstSpotAgain.emitted()).isZero();
        assertThat(fromTheFirstSpotAgain.alreadyInOutbox()).isEqualTo(2);
        assertThat(fromTheFirstSpotAgain.lastSpotId()).isEqualTo(first.lastSpotId());
        assertThat(reviewFailedRows(all)).hasSize(2);

        ReviewFailureReemissionRunner.Report second = cappedErasedOwnerRunner(first.lastSpotId().toString()).reemit();

        assertThat(second.emitted()).isEqualTo(2);
        assertThat(second.alreadyInOutbox()).isZero();
        assertThat(second.complete()).isFalse();

        ReviewFailureReemissionRunner.Report third = cappedErasedOwnerRunner(second.lastSpotId().toString()).reemit();

        assertThat(third.scanned()).isEqualTo(1);
        assertThat(third.emitted()).isEqualTo(1);
        assertThat(third.complete()).isTrue();
        assertThat(reviewFailedRows(all)).hasSize(5);
    }

    /** One batch of two spots per run. */
    private ReviewFailureReemissionRunner cappedErasedOwnerRunner(String startAfter) {
        return new ReviewFailureReemissionRunner(service, ReviewFailureReemissionRunner.Mode.ERASED_OWNER_SPOTS,
                false, 2, 1, startAfter);
    }

    private ReviewFailureReemissionRunner erasedOwnerRunner(boolean dryRun) {
        return new ReviewFailureReemissionRunner(service, ReviewFailureReemissionRunner.Mode.ERASED_OWNER_SPOTS,
                dryRun, 2, 100, null);
    }

    private void assertOwnerErasedEvent(JsonNode event, String previousStatus, Instant occurredAt) {
        assertThat(event.get("ownerUserId").asText()).isEqualTo(SENTINEL.toString());
        assertThat(event.get("reason").asText()).isEqualTo(ParkingSpotReviewFailedEvent.REASON_OWNER_ERASED);
        assertThat(event.get("previousStatus").asText()).isEqualTo(previousStatus);
        assertThat(Instant.parse(event.get("occurredAt").asText())).isEqualTo(occurredAt);
        // The erasure cleared the photo: there is nothing to link.
        assertThat(event.get("mediaId") == null || event.get("mediaId").isNull()).isTrue();
    }

    private Map<UUID, JsonNode> eventsBySpot(List<Map<String, Object>> rows) {
        Map<UUID, JsonNode> events = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            events.put((UUID) row.get("aggregate_id"), json((String) row.get("payload")));
        }
        return events;
    }

    private JsonNode json(String payload) {
        try {
            return objectMapper.readTree(payload);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** When the spot's {@code OWNER_ERASED} history row says it ended. */
    private Instant ownerErasedAt(UUID spotId) {
        return jdbc.queryForObject(
                "SELECT created_at FROM parking_spot_status_history WHERE spot_id = ? AND reason = 'OWNER_ERASED'",
                Timestamp.class, spotId).toInstant();
    }

    private List<Map<String, Object>> spotAndHistoryRows(UUID... spotIds) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (UUID spotId : spotIds) {
            rows.addAll(jdbc.queryForList("SELECT * FROM parking_spots WHERE id = ?", spotId));
            rows.addAll(jdbc.queryForList(
                    "SELECT * FROM parking_spot_status_history WHERE spot_id = ? ORDER BY id", spotId));
        }
        return rows;
    }

    /** A spot last updated at {@code lastUpdate}, as a real owner's spot is before its owner's erasure. */
    private UUID insertOwnedSpot(UUID owner, String status, Instant lastUpdate, Instant expiresAt) {
        UUID id = UUID.randomUUID();
        boolean published = expiresAt != null;
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    address_text, description, suitable_vehicle_types, parking_context, legal_status, status,
                    expires_at, created_at, updated_at, activated_at, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'Synthetic street', 'Synthetic spot', 'SEDAN', 'STREET_PARKING', 'LEGAL', ?, ?, ?, ?, ?, ?)
                """, id, owner, UUID.randomUUID(), status,
                published ? Timestamp.from(expiresAt) : null,
                Timestamp.from(lastUpdate.minus(Duration.ofMinutes(5))),
                Timestamp.from(lastUpdate),
                published ? Timestamp.from(lastUpdate.minus(Duration.ofMinutes(1))) : null,
                Timestamp.from(lastUpdate.plus(Duration.ofMinutes(5))));
        return id;
    }

    private static UserErasureRequestedEvent erasureRequest(UUID user) {
        return new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, Instant.now());
    }

    private static void awaitUninterruptibly(CountDownLatch latch) {
        try {
            if (!latch.await(30, TimeUnit.SECONDS)) {
                throw new IllegalStateException("not released within 30 s");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private List<Map<String, Object>> reviewFailedRows(UUID... spotIds) {
        List<Object> args = new ArrayList<>(List.of(ParkingSpotReviewFailedEvent.TYPE));
        args.addAll(List.of(spotIds));
        return jdbc.queryForList(
                "SELECT aggregate_id, event_id, payload FROM outbox_events WHERE event_type = ? AND aggregate_id IN ("
                        + String.join(", ", Collections.nCopies(spotIds.length, "?")) + ")",
                args.toArray());
    }

    private UUID insertSpot(UUID owner, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'SEDAN', 'STREET_PARKING', 'LEGAL', ?, now() + interval '1 day')
                """, id, owner, UUID.randomUUID(), status);
        return id;
    }

    private void insertHistory(UUID spotId, String previous, String next, String reason, Instant at) {
        jdbc.update("""
                INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, UUID.randomUUID(), spotId, previous, next, reason, Timestamp.from(at));
    }
}
