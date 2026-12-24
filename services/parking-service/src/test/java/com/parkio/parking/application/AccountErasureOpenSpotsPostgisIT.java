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
import java.time.temporal.ChronoUnit;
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
import org.springframework.dao.OptimisticLockingFailureException;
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
        open.put(insertPublished(owner, ParkingSpotStatus.VERIFIED, now.plusSeconds(540)), ParkingSpotStatus.VERIFIED);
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
        // The erased owner's spots: elapsed but not yet expired by the job, visible on the map
        // (verified or flagged), stuck in review, and waiting on an overdue AI check.
        insertPublished(owner, ParkingSpotStatus.ACTIVE, now.minusSeconds(60));
        insertPublished(owner, ParkingSpotStatus.VERIFIED, now.plusSeconds(480));
        insertPublished(owner, ParkingSpotStatus.SUSPICIOUS, now.plusSeconds(420));
        UUID ownerStuck = insertPending(owner, ParkingSpotStatus.PENDING_REVIEW, now.minus(Duration.ofDays(72)));
        insertPending(owner, ParkingSpotStatus.PENDING_VALIDATION, now.minusSeconds(600));
        // Everyone else's spots, which the jobs and the search must still handle.
        UUID bystanderElapsed = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.minusSeconds(120));
        UUID bystanderVisible = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.plusSeconds(480));
        UUID bystanderStuck = insertPending(bystander, ParkingSpotStatus.PENDING_REVIEW, now.minus(Duration.ofDays(71)));

        erasure.handle(request(owner));
        double timeoutSkipsBefore = counter("parkio.parking.moderation.timeout.job.skipped.count");
        double expirySkipsBefore = counter("parkio.parking.expiry.job.skipped.count");

        assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isEqualTo(1);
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
        assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isZero();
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
     * The tombstone keeps the user id with the erasure instant, and tombstones are never purged.
     * A spot or history row stamped with that instant could be joined back to the user, so the
     * spots erasure ends carry only times they already had: {@code updated_at} stays, the history
     * row follows the spot's last recorded change by one microsecond (so it still sorts last), a
     * pending spot's decision watermark becomes its last update, and a published spot's expiry is
     * capped there.
     */
    @Test
    void theSpotsErasureEndsCarryNoTimeThatLinksThemToTheTombstone() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        UUID inReview = insertPending(owner, ParkingSpotStatus.PENDING_REVIEW, now.minusSeconds(300));
        UUID published = insertPublished(owner, ParkingSpotStatus.ACTIVE, now.plusSeconds(480));
        // The publication was recorded after the spot's last update.
        Instant publishedAt = instant("SELECT activated_at FROM parking_spots WHERE id = ?", published);
        jdbc.update("""
                INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at)
                VALUES (?, ?, 'PENDING_VALIDATION', 'ACTIVE', 'AI_PASSED', ?)
                """, UUID.randomUUID(), published, Timestamp.from(publishedAt));
        Instant inReviewUpdated = updatedAt(inReview);
        Instant publishedUpdated = updatedAt(published);

        erasure.handle(request(owner));

        Instant erasedAt = instant("SELECT erased_at FROM erased_user_tombstones WHERE auth_user_id = ?", owner);
        assertThat(updatedAt(inReview)).isEqualTo(inReviewUpdated);
        assertThat(updatedAt(published)).isEqualTo(publishedUpdated);
        assertThat(instant("SELECT moderation_decided_at FROM parking_spots WHERE id = ?", inReview))
                .isEqualTo(inReviewUpdated);
        assertThat(instant("SELECT expires_at FROM parking_spots WHERE id = ?", published))
                .isEqualTo(publishedUpdated);
        assertThat(ownerErasedAt(inReview)).isEqualTo(inReviewUpdated.plus(1, ChronoUnit.MICROS));
        assertThat(ownerErasedAt(published)).isEqualTo(publishedAt.truncatedTo(ChronoUnit.MICROS)
                .plus(1, ChronoUnit.MICROS));
        assertThat(history(published)).containsExactly(
                "PENDING_VALIDATION->ACTIVE:AI_PASSED", "ACTIVE->EXPIRED:OWNER_ERASED");
        assertThat(erasedAt).isAfter(publishedUpdated.plus(Duration.ofMinutes(1)));

        // The join the tombstone would allow finds nothing within a minute of the erasure.
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM parking_spot_status_history h
                JOIN erased_user_tombstones t ON t.auth_user_id = ?
                WHERE h.reason = 'OWNER_ERASED'
                  AND h.created_at BETWEEN t.erased_at - interval '1 minute' AND t.erased_at + interval '1 minute'
                """, Long.class, owner)).isZero();
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM parking_spots s
                JOIN erased_user_tombstones t ON t.auth_user_id = ?
                WHERE s.owner_user_id = ?
                  AND (s.updated_at BETWEEN t.erased_at - interval '1 minute' AND t.erased_at + interval '1 minute'
                    OR s.moderation_decided_at BETWEEN t.erased_at - interval '1 minute' AND t.erased_at + interval '1 minute'
                    OR s.expires_at BETWEEN t.erased_at - interval '1 minute' AND t.erased_at + interval '1 minute')
                """, Long.class, owner, SENTINEL)).isZero();
    }

    /**
     * A copy of a spot loaded before the erasure, for example by a verdict or verification still
     * running, fails its optimistic lock instead of writing the owner id and photo back: ending an
     * open spot and anonymizing a closed one both bump the version.
     */
    @Test
    void aCopyLoadedBeforeTheErasureCannotWriteTheOwnerOrPhotoBack() {
        Instant now = Instant.now();
        UUID owner = UUID.randomUUID();
        UUID open = insertPublished(owner, ParkingSpotStatus.ACTIVE, now.plusSeconds(480));
        UUID closed = insertPublished(owner, ParkingSpotStatus.FILLED, now.plusSeconds(480));
        ParkingSpot staleOpen = spots.findById(open).orElseThrow();
        ParkingSpot staleClosed = spots.findById(closed).orElseThrow();

        erasure.handle(request(owner));

        assertThatThrownBy(() -> spots.save(staleOpen)).isInstanceOf(OptimisticLockingFailureException.class);
        assertThatThrownBy(() -> spots.save(staleClosed)).isInstanceOf(OptimisticLockingFailureException.class);
        for (UUID id : List.of(open, closed)) {
            assertThat(jdbc.queryForObject("SELECT owner_user_id FROM parking_spots WHERE id = ?", UUID.class, id))
                    .isEqualTo(SENTINEL);
            assertThat(jdbc.queryForObject("SELECT media_id FROM parking_spots WHERE id = ?", UUID.class, id))
                    .isNull();
        }
        assertThat(status(open)).isEqualTo("EXPIRED");
        assertThat(status(closed)).isEqualTo("FILLED");
    }

    /**
     * An erasure could leave a spot open without its photo when a driver gave the spot back at the
     * same moment. The job cannot load such a row; once its time is up it ends as the erasure would
     * have ended it, and is not skipped with a warning on every run.
     */
    @Test
    void theExpiryJobEndsAnElapsedSpotThatAnErasureLeftOpenWithoutItsPhoto() {
        Instant now = Instant.now();
        UUID elapsed = insertPublished(SENTINEL, ParkingSpotStatus.VERIFIED, now.minusSeconds(60));
        UUID running = insertPublished(SENTINEL, ParkingSpotStatus.ACTIVE, now.plusSeconds(300));
        clearPhoto(elapsed);
        clearPhoto(running);
        Instant lastUpdate = updatedAt(elapsed);
        long versionBefore = version(elapsed);
        double skipsBefore = counter("parkio.parking.expiry.job.skipped.count");

        assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isEqualTo(1);

        assertThat(spots.findById(elapsed).orElseThrow().status()).isEqualTo(ParkingSpotStatus.EXPIRED);
        assertThat(history(elapsed)).containsExactly("VERIFIED->EXPIRED:OWNER_ERASED");
        assertThat(ownerErasedAt(elapsed)).isEqualTo(lastUpdate.plus(1, ChronoUnit.MICROS));
        assertThat(updatedAt(elapsed)).isEqualTo(lastUpdate);
        assertThat(instant("SELECT expires_at FROM parking_spots WHERE id = ?", elapsed)).isEqualTo(lastUpdate);
        assertThat(version(elapsed)).isEqualTo(versionBefore + 1);
        assertThat(status(running)).isEqualTo("ACTIVE");
        assertThat(outboxEventTypes()).isEmpty();
        assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isZero();
        assertThat(counter("parkio.parking.expiry.job.skipped.count")).isEqualTo(skipsBefore);
    }

    /**
     * The expiry job against real PostgreSQL with two spots it cannot expire: one that fails to
     * load, because it names a vehicle type this build does not know, and a spot whose expiry
     * fails when it is written, after the job queued its history row and event.
     * Each rolls back alone and stays as it was; the rest of the batch expires. Candidates are
     * picked earliest expiry first, so such spots take a batch slot on every run: a batch that
     * holds only them expires nothing.
     */
    @Test
    void theExpiryJobRollsBackASpotItCannotExpireAloneAndGoesOn() {
        Instant now = Instant.now();
        UUID bystander = UUID.randomUUID();
        UUID unloadable = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.minusSeconds(600));
        jdbc.update("UPDATE parking_spots SET suitable_vehicle_types = 'UNKNOWN_TYPE' WHERE id = ?", unloadable);
        UUID unwritable = insertPublished(bystander, ParkingSpotStatus.SUSPICIOUS, now.minusSeconds(500));
        UUID elapsed = insertPublished(bystander, ParkingSpotStatus.VERIFIED, now.minusSeconds(400));
        UUID elapsedLast = insertPublished(bystander, ParkingSpotStatus.ACTIVE, now.minusSeconds(300));
        Map<UUID, Long> versionsBefore = Map.of(unloadable, version(unloadable), unwritable, version(unwritable));
        double skipsBefore = counter("parkio.parking.expiry.job.skipped.count");

        failExpiryWritesOf(unwritable);
        try {
            assertThat(parking.expireElapsedSpots(2, new UnexpiredSpots())).isZero();
            assertThat(counter("parkio.parking.expiry.job.skipped.count")).isEqualTo(skipsBefore + 2);
            assertThat(status(elapsed)).isEqualTo("VERIFIED");
            assertThat(status(elapsedLast)).isEqualTo("ACTIVE");

            assertThat(parking.expireElapsedSpots(100, new UnexpiredSpots())).isEqualTo(2);
            assertThat(counter("parkio.parking.expiry.job.skipped.count")).isEqualTo(skipsBefore + 4);
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS it_fail_expiry ON parking_spots");
            jdbc.execute("DROP FUNCTION IF EXISTS it_fail_expiry()");
        }

        assertThat(status(elapsed)).isEqualTo("EXPIRED");
        assertThat(status(elapsedLast)).isEqualTo("EXPIRED");
        assertThat(history(elapsed)).containsExactly("VERIFIED->EXPIRED:EXPIRED");
        assertThat(history(elapsedLast)).containsExactly("ACTIVE->EXPIRED:EXPIRED");
        assertThat(status(unloadable)).isEqualTo("ACTIVE");
        assertThat(status(unwritable)).isEqualTo("SUSPICIOUS");
        versionsBefore.forEach((id, version) -> assertThat(version(id)).isEqualTo(version));
        assertThat(history(unloadable)).isEmpty();
        assertThat(history(unwritable)).isEmpty();
        assertThat(jdbc.queryForList(
                "SELECT aggregate_id FROM outbox_events WHERE event_type = 'ParkingSpotExpired'", UUID.class))
                .containsExactlyInAnyOrder(elapsed, elapsedLast);
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM outcome_evaluation_triggers WHERE parking_spot_id IN (?, ?)",
                Long.class, unloadable, unwritable)).isZero();
    }

    /**
     * Rows an erasure left open before this fix: sentinel owner, no photo, still open. V44 ends
     * them as erasure now does, with no time of its own, leaves every other row alone, and changes
     * nothing when run again.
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
        Map<UUID, Long> versionsBefore = new LinkedHashMap<>();
        Map<UUID, Instant> updatedBefore = new LinkedHashMap<>();
        Map<UUID, Instant> expiresBefore = new LinkedHashMap<>();
        leftOpen.keySet().forEach(id -> {
            versionsBefore.put(id, version(id));
            updatedBefore.put(id, updatedAt(id));
            expiresBefore.put(id, instant("SELECT expires_at FROM parking_spots WHERE id = ?", id));
        });

        runV44();

        leftOpen.forEach((id, previous) -> {
            ParkingSpotStatus ended = previous.isPendingModeration()
                    ? ParkingSpotStatus.REVIEW_FAILED
                    : ParkingSpotStatus.EXPIRED;
            Instant lastUpdate = updatedBefore.get(id);
            assertThat(spots.findById(id).orElseThrow().status()).as(previous.name()).isEqualTo(ended);
            assertThat(history(id)).as(previous.name())
                    .containsExactly(previous.name() + "->" + ended.name() + ":OWNER_ERASED");
            assertThat(version(id)).as(previous.name()).isEqualTo(versionsBefore.get(id) + 1);
            assertThat(updatedAt(id)).as(previous.name()).isEqualTo(lastUpdate);
            assertThat(ownerErasedAt(id)).as(previous.name()).isEqualTo(lastUpdate.plus(1, ChronoUnit.MICROS));
            Instant decidedAt = instant("SELECT moderation_decided_at FROM parking_spots WHERE id = ?", id);
            Instant expiresAt = instant("SELECT expires_at FROM parking_spots WHERE id = ?", id);
            if (previous.isPendingModeration()) {
                assertThat(decidedAt).as(previous.name()).isEqualTo(lastUpdate);
                assertThat(expiresAt).as(previous.name()).isEqualTo(expiresBefore.get(id));
            } else {
                assertThat(decidedAt).as(previous.name()).isNull();
                assertThat(expiresAt).as(previous.name()).isEqualTo(lastUpdate);
            }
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

    /**
     * A spot published 10 minutes before it expires and last updated a minute before that. Keep
     * {@code expiresAt} at most 9 minutes from now, so the spot's last update is in the past.
     */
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

    /** What an erasure left behind before #816, or while a driver gave the spot back. */
    private void clearPhoto(UUID id) {
        jdbc.update("UPDATE parking_spots SET media_id = NULL WHERE id = ?", id);
    }

    /**
     * Makes PostgreSQL refuse to write this spot as expired, so its expiry fails at commit, after
     * the job has queued the spot's history row and event in the same transaction.
     */
    private void failExpiryWritesOf(UUID id) {
        jdbc.execute("""
                CREATE OR REPLACE FUNCTION it_fail_expiry() RETURNS trigger AS $$
                BEGIN
                    RAISE EXCEPTION 'synthetic expiry write failure';
                END
                $$ LANGUAGE plpgsql
                """);
        jdbc.execute("CREATE TRIGGER it_fail_expiry BEFORE UPDATE ON parking_spots FOR EACH ROW "
                + "WHEN (OLD.id = '" + id + "' AND NEW.status = 'EXPIRED') EXECUTE FUNCTION it_fail_expiry()");
    }

    private String status(UUID id) {
        return jdbc.queryForObject("SELECT status FROM parking_spots WHERE id = ?", String.class, id);
    }

    private Instant updatedAt(UUID id) {
        return instant("SELECT updated_at FROM parking_spots WHERE id = ?", id);
    }

    /** When the spot's {@code OWNER_ERASED} history row says it ended. */
    private Instant ownerErasedAt(UUID id) {
        return instant("SELECT created_at FROM parking_spot_status_history WHERE spot_id = ? AND reason = 'OWNER_ERASED'",
                id);
    }

    private Instant instant(String sql, Object... args) {
        Timestamp value = jdbc.queryForObject(sql, Timestamp.class, args);
        return value == null ? null : value.toInstant();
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
