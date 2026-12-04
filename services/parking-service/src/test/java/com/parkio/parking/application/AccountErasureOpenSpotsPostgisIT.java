package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.result.AiValidationApplyOutcome;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * #816 against real PostgreSQL (Flyway schema, PostGIS search, {@code FOR UPDATE SKIP LOCKED}
 * claims), with synthetic data only. Account erasure clears a spot's photo, and the parking
 * domain cannot load an open spot without one: the expiry job, nearby search and the moderation
 * timeout job used to fail on such a row. Erasure now ends the user's open spots in the same
 * transaction, a spot without a photo loads once it is closed, and the V44 migration ends the
 * rows an erasure left open before this fix.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class AccountErasureOpenSpotsPostgisIT {

    private static final UUID SENTINEL = AccountErasureHandler.ERASED_USER_SENTINEL;
    private static final String V44 = "db/migration/V44__end_open_spots_left_without_a_photo.sql";
    private static final double LAT = 41.0082;
    private static final double LNG = 28.9784;

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_parking_erasure_spots_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private ParkingApplicationService parking;

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private MeterRegistry meterRegistry;

    @BeforeEach
    void clearSpots() {
        jdbc.update("DELETE FROM parking_spot_view_logs");
        jdbc.update("DELETE FROM parking_spot_search_logs");
        jdbc.update("DELETE FROM outcome_evaluation_triggers");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_spots");
    }

    @Test
    void everyOpenSpotOfAnErasedOwnerEndsInAClosedStatusAndStillLoads() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        Map<UUID, ParkingSpotStatus> open = new LinkedHashMap<>();
        open.put(insertPending(owner, ParkingSpotStatus.PENDING_VALIDATION, now.minusSeconds(60)),
                ParkingSpotStatus.PENDING_VALIDATION);
        open.put(insertPending(owner, ParkingSpotStatus.PENDING_REVIEW, now.minusSeconds(300)),
                ParkingSpotStatus.PENDING_REVIEW);
        open.put(insertPublished(owner, ParkingSpotStatus.ACTIVE, now.plusSeconds(480)), ParkingSpotStatus.ACTIVE);
        open.put(insertPublished(owner, ParkingSpotStatus.VERIFIED, now.plusSeconds(900)), ParkingSpotStatus.VERIFIED);
        open.put(insertPublished(owner, ParkingSpotStatus.SUSPICIOUS, now.plusSeconds(300)),
                ParkingSpotStatus.SUSPICIOUS);
        UUID filled = insertPublished(owner, ParkingSpotStatus.FILLED, now.plusSeconds(300));
        UUID rejected = insertPending(owner, ParkingSpotStatus.REJECTED, now.minusSeconds(600));
        Map<UUID, Long> versionsBefore = new LinkedHashMap<>();
        open.keySet().forEach(id -> versionsBefore.put(id, version(id)));

        erasure.handle(request(owner));
        Instant erasedBy = Instant.now();

        open.forEach((id, previous) -> {
            ParkingSpotStatus ended = previous.isPendingModeration()
                    ? ParkingSpotStatus.REVIEW_FAILED
                    : ParkingSpotStatus.EXPIRED;
            ParkingSpot spot = spots.findById(id).orElseThrow();
            assertThat(spot.status()).as(previous.name()).isEqualTo(ended);
            assertThat(spot.mediaId()).as(previous.name()).isNull();
            assertThat(spot.ownerUserId()).as(previous.name()).isEqualTo(SENTINEL);
            assertThat(spot.isVisibleForSearch(erasedBy)).as(previous.name()).isFalse();
            assertThat(version(id)).as(previous.name()).isGreaterThan(versionsBefore.get(id));
            assertThat(history(id)).as(previous.name())
                    .containsExactly(previous.name() + "->" + ended.name() + ":OWNER_ERASED");
            if (previous.isPendingModeration()) {
                assertThat(spot.moderationDecidedAt()).as(previous.name()).isNotNull();
            } else {
                assertThat(spot.expiresAt()).as(previous.name()).isBeforeOrEqualTo(erasedBy);
            }
        });
        // Closed spots keep their status; only the owner, photo and free text are cleared.
        assertThat(spots.findById(filled).orElseThrow().status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(spots.findById(rejected).orElseThrow().status()).isEqualTo(ParkingSpotStatus.REJECTED);
        assertThat(history(filled)).isEmpty();
        assertThat(history(rejected)).isEmpty();
        // Ending the spots publishes nothing: the ACK is the only outbox row.
        assertThat(outboxEventTypes()).containsExactly("UserErasureAcknowledged");
    }

    @Test
    void expiryNearbySearchAndTimeoutsRunWithAnErasedOwnersSpotsPresent() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        UUID bystander = UUID.randomUUID();
        // The erased owner's spots: elapsed but not yet expired by the job, visible on the map,
        // stuck in review, and waiting on an overdue AI check.
        insertPublished(owner, ParkingSpotStatus.ACTIVE, now.minusSeconds(60));
        insertPublished(owner, ParkingSpotStatus.VERIFIED, now.plusSeconds(480));
        UUID ownerStuck = insertPending(owner, ParkingSpotStatus.PENDING_REVIEW, now.minus(Duration.ofDays(72)));
        insertPending(owner, ParkingSpotStatus.PENDING_VALIDATION, now.minusSeconds(600));
        // Everyone else's spots, which the jobs and the search must still handle.
        UUID bystanderElapsed = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.minusSeconds(120));
        UUID bystanderVisible = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.plusSeconds(480));
        UUID bystanderStuck = insertPending(bystander, ParkingSpotStatus.PENDING_REVIEW, now.minus(Duration.ofDays(71)));

        erasure.handle(request(owner));
        double timeoutSkipsBefore = counter("parkio.parking.moderation.timeout.job.skipped.count");
        double expirySkipsBefore = counter("parkio.parking.expiry.job.skipped.count");

        assertThat(parking.expireElapsedSpots(100)).isEqualTo(1);
        assertThat(status(bystanderElapsed)).isEqualTo("EXPIRED");

        UUID searcher = UUID.randomUUID();
        List<UUID> found = parking.searchNearby(new SearchNearbyQuery(searcher, LAT, LNG, 1000.0, 50)).stream()
                .map(ParkingSpot::id)
                .toList();
        assertThat(found).containsExactly(bystanderVisible);

        assertThat(parking.processModerationTimeouts(100)).isEqualTo(1);
        assertThat(status(bystanderStuck)).isEqualTo("REVIEW_FAILED");
        assertThat(history(bystanderStuck)).containsExactly("PENDING_REVIEW->REVIEW_FAILED:STALE_BEFORE_PUBLICATION");
        assertThat(history(ownerStuck)).containsExactly("PENDING_REVIEW->REVIEW_FAILED:OWNER_ERASED");

        assertThat(counter("parkio.parking.moderation.timeout.job.skipped.count")).isEqualTo(timeoutSkipsBefore);
        assertThat(counter("parkio.parking.expiry.job.skipped.count")).isEqualTo(expirySkipsBefore);
        // Nothing left to do on the next runs.
        assertThat(parking.expireElapsedSpots(100)).isZero();
        assertThat(parking.processModerationTimeouts(100)).isZero();
    }

    @Test
    void lateVerdictsAndLookupsAboutAnErasedOwnersSpotsSettleWithoutAWrite() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        UUID validating = insertPending(owner, ParkingSpotStatus.PENDING_VALIDATION, now.minusSeconds(60));
        UUID inReview = insertPending(owner, ParkingSpotStatus.PENDING_REVIEW, now.minusSeconds(300));
        UUID published = insertPublished(owner, ParkingSpotStatus.ACTIVE, now.plusSeconds(480));
        erasure.handle(request(owner));
        Map<UUID, Long> versions = Map.of(
                validating, version(validating), inReview, version(inReview), published, version(published));

        // A verdict already on its way when the account was erased.
        AiValidationApplyOutcome passed = parking.applyAiValidationResult(
                validating, "PASSED", List.of(), UUID.randomUUID(), Instant.now());
        parking.approveSpotByModerator(inReview, UUID.randomUUID(), Instant.now());
        parking.approveSpotFromReviewQueue(inReview, UUID.randomUUID(), Instant.now(), UUID.randomUUID());
        parking.rejectSpotByModerator(published, UUID.randomUUID(), Instant.now());

        assertThat(passed.kind()).isEqualTo(AiValidationApplyOutcome.Kind.NO_CHANGE);
        assertThat(status(validating)).isEqualTo("REVIEW_FAILED");
        assertThat(status(inReview)).isEqualTo("REVIEW_FAILED");
        assertThat(status(published)).isEqualTo("EXPIRED");
        versions.forEach((id, version) -> assertThat(version(id)).isEqualTo(version));
        assertThat(outboxEventTypes()).containsExactly("UserErasureAcknowledged");

        // A lookup answers as for any closed spot, without asking media-service for a photo.
        UUID viewer = UUID.randomUUID();
        assertThatThrownBy(() -> parking.getSpotForViewer(published, viewer, false))
                .isInstanceOfSatisfying(ParkingException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND));
        assertThatThrownBy(() -> parking.getSpotMediaAccessUrl(inReview, viewer, true))
                .isInstanceOfSatisfying(ParkingException.class,
                        e -> assertThat(e.errorCode()).isEqualTo(ParkingErrorCode.SPOT_NOT_FOUND));
    }

    /**
     * Rows an erasure left open before this fix: sentinel owner, no photo, still open. V44 ends
     * them as erasure now does, leaves every other row alone, and changes nothing when run again.
     */
    @Test
    void theV44MigrationEndsTheSpotsAnEarlierErasureLeftOpen() {
        Instant now = Instant.now();
        Map<UUID, ParkingSpotStatus> leftOpen = new LinkedHashMap<>();
        for (ParkingSpotStatus status : List.of(ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.PENDING_REVIEW)) {
            leftOpen.put(insertPending(SENTINEL, status, now.minusSeconds(300)), status);
        }
        for (ParkingSpotStatus status : List.of(
                ParkingSpotStatus.ACTIVE, ParkingSpotStatus.VERIFIED, ParkingSpotStatus.SUSPICIOUS)) {
            leftOpen.put(insertPublished(SENTINEL, status, now.plusSeconds(300)), status);
        }
        UUID closedWithoutPhoto = insertPublished(SENTINEL, ParkingSpotStatus.EXPIRED, now.minusSeconds(60));
        leftOpen.keySet().forEach(this::clearPhoto);
        clearPhoto(closedWithoutPhoto);
        UUID healthyPending = insertPending(UUID.randomUUID(), ParkingSpotStatus.PENDING_REVIEW, now.minusSeconds(60));
        UUID healthyPublished = insertPublished(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, now.plusSeconds(300));
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM flyway_schema_history WHERE version = '44' AND success", Long.class))
                .isEqualTo(1L);

        runV44();

        leftOpen.forEach((id, previous) -> {
            ParkingSpotStatus ended = previous.isPendingModeration()
                    ? ParkingSpotStatus.REVIEW_FAILED
                    : ParkingSpotStatus.EXPIRED;
            assertThat(spots.findById(id).orElseThrow().status()).as(previous.name()).isEqualTo(ended);
            assertThat(history(id)).as(previous.name())
                    .containsExactly(previous.name() + "->" + ended.name() + ":OWNER_ERASED");
        });
        assertThat(status(closedWithoutPhoto)).isEqualTo("EXPIRED");
        assertThat(history(closedWithoutPhoto)).isEmpty();
        assertThat(status(healthyPending)).isEqualTo("PENDING_REVIEW");
        assertThat(status(healthyPublished)).isEqualTo("ACTIVE");
        assertThat(outboxEventTypes()).isEmpty();

        long historyRows = jdbc.queryForObject("SELECT count(*) FROM parking_spot_status_history", Long.class);
        runV44();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM parking_spot_status_history", Long.class))
                .isEqualTo(historyRows);
    }

    private void runV44() {
        new ResourceDatabasePopulator(new ClassPathResource(V44)).execute(dataSource);
    }

    private UUID insertPending(UUID owner, ParkingSpotStatus status, Instant createdAt) {
        return insertSpot(owner, status, createdAt, null, null, createdAt.plus(Duration.ofMinutes(10)));
    }

    private UUID insertPublished(UUID owner, ParkingSpotStatus status, Instant expiresAt) {
        Instant activatedAt = expiresAt.minus(Duration.ofMinutes(10));
        return insertSpot(owner, status, activatedAt.minusSeconds(60), activatedAt, expiresAt, activatedAt);
    }

    private UUID insertSpot(UUID owner, ParkingSpotStatus status, Instant createdAt, Instant activatedAt,
                            Instant expiresAt, Instant moderationDeadlineAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (
                    id, owner_user_id, media_id, latitude, longitude, location,
                    address_text, description, manual_location_edited, suitable_vehicle_types,
                    parking_context, legal_status, violation_reasons, status,
                    confidence_score, verification_count, filled_report_count,
                    expires_at, created_at, updated_at, version,
                    activated_at, moderation_deadline_at, moderation_attempts
                ) VALUES (
                    ?, ?, ?, ?, ?, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography,
                    'Synthetic street', 'Synthetic spot', false, 'SEDAN', 'STREET_PARKING', 'LEGAL', '',
                    ?, 1.0, 0, 0, ?, ?, ?, 0, ?, ?, 0
                )
                """,
                id, owner, UUID.randomUUID(), LAT, LNG, LNG, LAT, status.name(),
                expiresAt == null ? null : Timestamp.from(expiresAt),
                Timestamp.from(createdAt),
                Timestamp.from(createdAt),
                activatedAt == null ? null : Timestamp.from(activatedAt),
                Timestamp.from(moderationDeadlineAt));
        return id;
    }

    /** What an erasure before #816 left behind. */
    private void clearPhoto(UUID id) {
        jdbc.update("UPDATE parking_spots SET media_id = NULL WHERE id = ?", id);
    }

    private String status(UUID id) {
        return jdbc.queryForObject("SELECT status FROM parking_spots WHERE id = ?", String.class, id);
    }

    private long version(UUID id) {
        return jdbc.queryForObject("SELECT version FROM parking_spots WHERE id = ?", Long.class, id);
    }

    private List<String> history(UUID id) {
        return jdbc.queryForList("""
                SELECT previous_status || '->' || new_status || ':' || reason
                FROM parking_spot_status_history WHERE spot_id = ? ORDER BY created_at
                """, String.class, id);
    }

    private List<String> outboxEventTypes() {
        return jdbc.queryForList("SELECT event_type FROM outbox_events", String.class);
    }

    private double counter(String name) {
        return meterRegistry.get(name).counter().count();
    }

    private static UserErasureRequestedEvent request(UUID user) {
        return new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, Instant.now());
    }
}
