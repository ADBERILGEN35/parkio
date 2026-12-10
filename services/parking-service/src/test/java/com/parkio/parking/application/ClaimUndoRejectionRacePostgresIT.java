package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.testsupport.PostgisTestImages;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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
 * A moderator's rejection and the claimer's undo reach the same taken spot at once, in two real
 * transactions: the spot's row lock puts them one after the other, and a rejection that commits first
 * keeps the spot taken.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ClaimUndoRejectionRacePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_claim_undo_race_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired ParkingApplicationService parking;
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
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
    }

    @Test
    void aRejectionHoldingTheSpotWhenTheUndoArrivesKeepsTheSpotTaken() throws Exception {
        Instant now = Instant.now();
        ParkingSpot spot = spots.save(new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                now.plus(10, ChronoUnit.MINUTES), now.minusSeconds(60), now.minusSeconds(60), null,
                now.minusSeconds(60), now.plus(Duration.ofHours(24)), 0, now.minusSeconds(60), null, null));
        UUID claimer = UUID.randomUUID();
        SpotView claim = parking.claimSpotWithRecord(spot.id(), claimer);
        assertThat(claim.claimUndoableUntil()).isNotNull();

        TransactionTemplate transaction = new TransactionTemplate(transactionManager);
        CountDownLatch rejectionHoldsTheSpot = new CountDownLatch(1);
        CountDownLatch undoStarted = new CountDownLatch(1);
        CompletableFuture<Void> rejection = CompletableFuture.runAsync(() -> transaction.executeWithoutResult(tx -> {
            spots.lockById(spot.id()).orElseThrow();
            rejectionHoldsTheSpot.countDown();
            await(undoStarted);
            sleep(500);
            parking.rejectSpotByModerator(spot.id(), UUID.randomUUID(), Instant.now(), UUID.randomUUID(), "race");
        }));
        assertThat(rejectionHoldsTheSpot.await(30, TimeUnit.SECONDS)).isTrue();
        CompletableFuture<ParkingSession> undo = CompletableFuture.supplyAsync(() -> {
            undoStarted.countDown();
            return parking.cancelParkingSession(claimer, claim.parkingSessionId());
        });
        sleep(250);
        assertThat(undo).as("the undo waits for the spot's lock").isNotDone();

        rejection.get(30, TimeUnit.SECONDS);
        ParkingSession cancelled = undo.get(30, TimeUnit.SECONDS);

        assertThat(cancelled.getClaimUndoneAt()).isNull();
        assertThat(spots.findById(spot.id()).orElseThrow().status()).isEqualTo(ParkingSpotStatus.FILLED);
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM outbox_events WHERE aggregate_id = ? AND event_type = 'ParkingSpotClaimUndone'",
                Integer.class, spot.id())).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM outbox_events WHERE aggregate_id = ? AND event_type = 'ParkingSpotRejectionApplied'",
                Integer.class, spot.id())).isEqualTo(1);
    }

    /** The undo names the claim's instant exactly as the claim event did, after the record went through the database. */
    @Test
    void theUndoEventNamesTheClaimEventsInstantAfterTheRecordWasStored() throws Exception {
        Instant now = Instant.now();
        ParkingSpot spot = spots.save(new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                now.plus(10, ChronoUnit.MINUTES), now.minusSeconds(60), now.minusSeconds(60), null,
                now.minusSeconds(60), now.plus(Duration.ofHours(24)), 0, now.minusSeconds(60), null, null));
        UUID claimer = UUID.randomUUID();
        SpotView claim = parking.claimSpotWithRecord(spot.id(), claimer);

        parking.cancelParkingSession(claimer, claim.parkingSessionId());

        ObjectMapper json = new ObjectMapper();
        JsonNode claimed = json.readTree(jdbc.queryForObject(
                "SELECT payload FROM outbox_events WHERE aggregate_id = ? AND event_type = 'ParkingSpotClaimed'",
                String.class, spot.id()));
        JsonNode undone = json.readTree(jdbc.queryForObject(
                "SELECT payload FROM outbox_events WHERE aggregate_id = ? AND event_type = 'ParkingSpotClaimUndone'",
                String.class, spot.id()));
        assertThat(Instant.parse(undone.get("claimedAt").asText()))
                .isEqualTo(Instant.parse(claimed.get("occurredAt").asText()));
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private static void sleep(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }
}
