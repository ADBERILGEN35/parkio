package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import java.util.function.BiConsumer;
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
 * A driver gives a claimed spot back while the account of the spot's owner is deleted, in two real transactions:
 * the deletion waits for the driver, finds the spot open again and ends it before it clears the photo. An open
 * spot without a photo cannot be loaded, so every search near it would fail.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class AccountErasureClaimUndoRacePostgresIT {

    private static final double LAT = 41.0082;
    private static final double LNG = 28.9784;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_erasure_claim_undo_race_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired ParkingApplicationService parking;
    @Autowired AccountErasureHandler erasure;
    @Autowired ParkingSpotRepository spots;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager transactionManager;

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
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
    }

    @Test
    void aSpotTheDriverLeavesDuringTheDeletionEndsWithTheOwnersAccount() throws Exception {
        assertEndsWithTheOwnersAccount((driver, record) -> parking.completeParkingSession(driver, record));
    }

    @Test
    void aSpotWhoseClaimIsCancelledDuringTheDeletionEndsWithTheOwnersAccount() throws Exception {
        assertEndsWithTheOwnersAccount((driver, record) -> parking.cancelParkingSession(driver, record));
    }

    private void assertEndsWithTheOwnersAccount(BiConsumer<UUID, UUID> givingBack) throws Exception {
        UUID owner = UUID.randomUUID();
        UUID driver = UUID.randomUUID();
        UUID spot = activeSpot(owner);
        SpotView claim = parking.claimSpotWithRecord(spot, driver);
        CountDownLatch givenBack = new CountDownLatch(1);
        CountDownLatch deletionWaits = new CountDownLatch(1);
        CompletableFuture<Void> driversRequest = CompletableFuture.runAsync(() ->
                new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
                    givingBack.accept(driver, claim.parkingSessionId());
                    tx.flush();
                    givenBack.countDown();
                    await(deletionWaits);
                }));
        CompletableFuture<Void> deletion;
        try {
            assertThat(givenBack.await(30, TimeUnit.SECONDS)).isTrue();
            deletion = CompletableFuture.runAsync(() -> erasure.handle(
                    new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, Instant.now())));
            awaitDeletionWaitingForTheSpot();
        } finally {
            deletionWaits.countDown();
            driversRequest.get(30, TimeUnit.SECONDS);
        }
        deletion.get(30, TimeUnit.SECONDS);

        assertThat(jdbc.queryForMap("SELECT status, media_id FROM parking_spots WHERE id = ?", spot))
                .containsEntry("status", "EXPIRED")
                .containsEntry("media_id", null);
        assertThat(jdbc.queryForList(
                "SELECT reason FROM parking_spot_status_history WHERE spot_id = ? ORDER BY created_at",
                String.class, spot)).containsExactly("CLAIMED", "CLAIM_UNDONE", "OWNER_ERASED");
        assertThat(parking.searchNearby(new SearchNearbyQuery(UUID.randomUUID(), LAT, LNG, 500.0, 20))).isEmpty();
    }

    private void awaitDeletionWaitingForTheSpot() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (jdbc.queryForObject("""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%parking_spots%'
                """, Integer.class) == 0) {
            assertThat(System.nanoTime() - deadline).as("the deletion does not wait for the driver").isNegative();
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
        }
    }

    private UUID activeSpot(UUID owner) {
        Instant now = Instant.now();
        return spots.save(new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(),
                LAT, LNG, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                now.plus(Duration.ofMinutes(10)), now.minusSeconds(60), now.minusSeconds(60), null,
                now.minusSeconds(60), now.plus(Duration.ofHours(24)), 0, now.minusSeconds(60), null, null)).id();
    }

    private static void await(CountDownLatch latch) {
        try {
            assertThat(latch.await(30, TimeUnit.SECONDS)).isTrue();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }
}
