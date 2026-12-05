package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService;
import com.parkio.parking.application.ReviewFailureReemissionApplicationService.BatchResult;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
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

        ReviewFailureReemissionRunner.Report dryRun = new ReviewFailureReemissionRunner(service, true, 1, 100).reemit();

        assertThat(dryRun.emitted()).isEqualTo(1);
        assertThat(dryRun.withoutHistory()).isEqualTo(1);
        assertThat(dryRun.erasedOwnerSpots()).isEqualTo(1);
        assertThat(dryRun.complete()).isTrue();
        assertThat(reviewFailedRows(failed, erasedOwners, withoutHistory, active)).isEmpty();

        ReviewFailureReemissionRunner.Report execution = new ReviewFailureReemissionRunner(service, false, 1, 100).reemit();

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

        ReviewFailureReemissionRunner.Report again = new ReviewFailureReemissionRunner(service, false, 1, 100).reemit();

        assertThat(again.emitted()).isZero();
        assertThat(again.alreadyInOutbox()).isEqualTo(1);
        assertThat(reviewFailedRows(failed, erasedOwners, withoutHistory, active)).hasSize(1);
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
