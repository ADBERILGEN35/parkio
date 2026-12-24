package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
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
 * The claim limit where two requests of one account really run at once. One claim per hour here, so the second
 * one is one too many.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest(properties = "parkio.parking.claim.max-per-hour=1")
class CommunityClaimRulesPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_claim_rules_it")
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
    }

    /**
     * The first request has claimed and given back its spot, but not committed yet, when the second one asks: a
     * count made before the second record is stored would not see the first claim.
     */
    @Test
    void aClaimMadeWhileAnotherOneOfTheSameDriverIsStillOpenIsCounted() throws Exception {
        UUID driver = UUID.randomUUID();
        UUID first = listedSpot();
        UUID second = listedSpot();
        CountDownLatch firstEnded = new CountDownLatch(1);
        CountDownLatch secondWaits = new CountDownLatch(1);
        CompletableFuture<Void> firstRequest = CompletableFuture.runAsync(() ->
                new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
                    SpotView claim = parking.claimSpotWithRecord(first, driver);
                    parking.cancelParkingSession(driver, claim.parkingSessionId());
                    firstEnded.countDown();
                    await(secondWaits);
                }));
        assertThat(firstEnded.await(30, TimeUnit.SECONDS)).isTrue();
        CompletableFuture<SpotView> secondRequest =
                CompletableFuture.supplyAsync(() -> parking.claimSpotWithRecord(second, driver));
        awaitWaitingInsertOfARecord();
        secondWaits.countDown();
        firstRequest.get(30, TimeUnit.SECONDS);

        assertThatThrownBy(() -> secondRequest.get(30, TimeUnit.SECONDS))
                .cause()
                .isInstanceOfSatisfying(ParkingException.class,
                        refusal -> assertThat(refusal.errorCode().name()).isEqualTo("CLAIM_LIMIT_REACHED"));
        assertThat(spots.findById(second).orElseThrow().status()).isEqualTo(ParkingSpotStatus.ACTIVE);
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM parking_sessions WHERE user_id = ?", Integer.class, driver)).isEqualTo(1);
    }

    private void awaitWaitingInsertOfARecord() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (jdbc.queryForObject("""
                SELECT count(*) FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND query ILIKE 'insert into parking_sessions%'
                """, Integer.class) == 0) {
            assertThat(System.nanoTime() - deadline).as("the second claim does not wait for the first").isNegative();
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(20));
        }
    }

    private UUID listedSpot() {
        Instant now = Instant.now();
        return spots.save(new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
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
