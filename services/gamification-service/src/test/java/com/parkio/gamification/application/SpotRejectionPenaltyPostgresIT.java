package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.gamification.application.event.UserErasureRequestedEvent;
import com.parkio.gamification.infrastructure.lifecycle.SpotRejectionPenaltyHousekeeping;
import com.parkio.gamification.infrastructure.persistence.SpotRejectionPenaltyRepositoryAdapter;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The per-spot rejection penalty on PostgreSQL with the Flyway schema: row lock, event order, erasure. */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class SpotRejectionPenaltyPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    private static final Instant T0 = Instant.parse("2026-12-01T10:00:00Z");

    @Autowired private GamificationApplicationService service;
    @Autowired private AccountErasureHandler erasure;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private SpotRejectionPenaltyRepositoryAdapter rejectionRows;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM spot_rejection_penalties");
        jdbc.update("DELETE FROM point_transactions");
        jdbc.update("DELETE FROM trust_adjustments");
        jdbc.update("DELETE FROM trust_scores");
        jdbc.update("DELETE FROM user_level_progress");
    }

    /** On the real schema and outbox: whichever event comes first, both facts name the applied rejection. */
    @ParameterizedTest(name = "applied rejection first: {0}")
    @ValueSource(booleans = {true, false})
    void thePenaltyNamesTheAppliedRejectionInEitherOrder(boolean appliedFirst) {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        jdbc.update("INSERT INTO user_level_progress (user_id, total_points) VALUES (?, 60)", owner);
        ParkingSpotRejectedByModeratorEvent decision = decision(spot, owner, T0);
        ParkingSpotRejectionAppliedEvent rejection = applied(spot, owner, "MODERATOR", T0.plusSeconds(1));

        if (appliedFirst) {
            service.handleParkingSpotRejectionApplied(rejection);
            assertThat(penaltyRows(owner)).isZero();
            service.handleParkingSpotRejectedByModerator(decision);
        } else {
            service.handleParkingSpotRejectedByModerator(decision);
            assertThat(penaltyRows(owner)).isZero();
            service.handleParkingSpotRejectionApplied(rejection);
        }
        jdbc.update("DELETE FROM inbox_events");
        service.handleParkingSpotRejectionApplied(rejection);
        service.handleParkingSpotRejectedByModerator(decision);

        assertThat(penaltyRows(owner)).isOne();
        assertThat(trust(owner)).isEqualTo(90);
        assertThat(jdbc.queryForList("""
                SELECT event_type || ' ' || (payload::jsonb ->> 'relatedEventId') FROM outbox_events
                WHERE aggregate_id = ? AND event_type IN ('PointsDeducted', 'TrustScoreUpdated')
                """, String.class, owner)).containsExactlyInAnyOrder(
                        "PointsDeducted " + rejection.eventId(), "TrustScoreUpdated " + rejection.eventId());
    }

    @Test
    void decisionAndAppliedRejectionArrivingTogetherPenaliseExactlyOnce() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        List<UUID> owners = new ArrayList<>();
        try {
            for (int i = 0; i < 20; i++) {
                UUID owner = UUID.randomUUID();
                UUID spot = UUID.randomUUID();
                owners.add(owner);
                CountDownLatch start = new CountDownLatch(1);
                Callable<Void> moderator = () -> {
                    start.await();
                    service.handleParkingSpotRejectedByModerator(decision(spot, owner, T0.plusSeconds(60)));
                    return null;
                };
                Callable<Void> parking = () -> {
                    start.await();
                    service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", T0.plusSeconds(61)));
                    return null;
                };
                Future<Void> first = pool.submit(moderator);
                Future<Void> second = pool.submit(parking);
                start.countDown();
                first.get(30, TimeUnit.SECONDS);
                second.get(30, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }

        for (UUID owner : owners) {
            assertThat(penaltyRows(owner)).as("penalties of %s", owner).isOne();
            assertThat(trust(owner)).isEqualTo(90);
        }
    }

    @Test
    void erasureRemovesTheOwnersWaitingRejectionAndItIsNeverPenalised() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(decision(spot, owner, T0.plusSeconds(60)));
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM spot_rejection_penalties WHERE owner_user_id = ?", Long.class, owner)).isOne();

        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, T0.plusSeconds(90)));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", T0.plusSeconds(61)));

        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM spot_rejection_penalties WHERE owner_user_id = ?", Long.class, owner)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM point_transactions WHERE related_spot_id = ?", Long.class, spot)).isZero();
    }

    @Test
    void erasureRacingBothHandlersNeverDeadlocksAndLeavesNoRowOfTheOwner() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            for (int i = 0; i < 20; i++) {
                UUID owner = UUID.randomUUID();
                UUID spot = UUID.randomUUID();
                CountDownLatch start = new CountDownLatch(1);
                List<Future<Void>> runs = List.of(
                        pool.submit(() -> {
                            start.await();
                            service.handleParkingSpotRejectedByModerator(decision(spot, owner, T0.plusSeconds(60)));
                            return null;
                        }),
                        pool.submit(() -> {
                            start.await();
                            service.handleParkingSpotRejectionApplied(
                                    applied(spot, owner, "MODERATOR", T0.plusSeconds(61)));
                            return null;
                        }),
                        pool.submit(() -> {
                            start.await();
                            erasure.handle(new UserErasureRequestedEvent(
                                    UUID.randomUUID(), UUID.randomUUID(), owner, T0.plusSeconds(62)));
                            return null;
                        }));
                start.countDown();
                for (Future<Void> run : runs) {
                    run.get(30, TimeUnit.SECONDS); // a deadlock victim would fail here
                }
                assertThat(jdbc.queryForObject(
                        "SELECT count(*) FROM spot_rejection_penalties WHERE owner_user_id = ?", Long.class, owner))
                        .isZero();
                assertThat(penaltyRows(owner)).isZero();
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void housekeepingCountsLongWaitingDecisionsAndDeletesRowsPastTheRetention() {
        Instant now = T0.plus(Duration.ofDays(60));
        UUID waitingOwner = UUID.randomUUID();
        row(UUID.randomUUID(), waitingOwner, null, null, now.minus(Duration.ofHours(2)));   // waiting, counted
        row(UUID.randomUUID(), UUID.randomUUID(), null, null, now.minus(Duration.ofMinutes(5))); // too young
        row(UUID.randomUUID(), UUID.randomUUID(), now, now, now.minus(Duration.ofHours(3))); // finished
        UUID oldWaiting = UUID.randomUUID();
        UUID oldOwnerless = UUID.randomUUID();
        UUID oldFinished = UUID.randomUUID();
        row(oldWaiting, UUID.randomUUID(), null, null, now.minus(Duration.ofDays(46)));
        row(oldOwnerless, null, now.minus(Duration.ofDays(46)), null, now.minus(Duration.ofDays(46)));
        row(oldFinished, UUID.randomUUID(), now.minus(Duration.ofDays(50)), now.minus(Duration.ofDays(50)),
                now.minus(Duration.ofDays(50)));
        SpotRejectionPenaltyHousekeeping housekeeping = new SpotRejectionPenaltyHousekeeping(
                rejectionRows, Clock.fixed(now, ZoneOffset.UTC), true,
                Duration.ofDays(30), Duration.ofDays(15), Duration.ofHours(1), 2);

        assertThat(housekeeping.waitingCount(now)).isEqualTo(2); // the 2-hour one and the 46-day one

        assertThat(housekeeping.run()).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM spot_rejection_penalties", Long.class)).isEqualTo(3);
        assertThat(housekeeping.waitingCount(now)).isOne();
    }

    private void row(UUID spot, UUID owner, Instant appliedAt, Instant penalisedAt, Instant createdAt) {
        jdbc.update("INSERT INTO spot_rejection_penalties (parking_spot_id, owner_user_id, applied_at, penalised_at,"
                        + " created_at) VALUES (?, ?, ?, ?, ?)",
                spot, owner, appliedAt == null ? null : Timestamp.from(appliedAt),
                penalisedAt == null ? null : Timestamp.from(penalisedAt), Timestamp.from(createdAt));
    }

    private long penaltyRows(UUID owner) {
        return jdbc.queryForObject(
                "SELECT count(*) FROM point_transactions WHERE user_id = ? AND source_type = 'PENALTY_ILLEGAL_RISK'",
                Long.class, owner);
    }

    private int trust(UUID owner) {
        return jdbc.queryForObject("SELECT score FROM trust_scores WHERE user_id = ?", Integer.class, owner);
    }

    private static ParkingSpotRejectedByModeratorEvent decision(UUID spot, UUID owner, Instant at) {
        return new ParkingSpotRejectedByModeratorEvent(UUID.randomUUID(), spot, owner, UUID.randomUUID(),
                UUID.randomUUID(), "ILLEGAL_OR_RISKY", at);
    }

    private static ParkingSpotRejectionAppliedEvent applied(UUID spot, UUID owner, String source, Instant at) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot, owner, source,
                "MANUAL_MODERATOR_REJECTION", null, at);
    }
}
