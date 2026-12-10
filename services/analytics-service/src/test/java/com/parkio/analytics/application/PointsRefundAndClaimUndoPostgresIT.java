package com.parkio.analytics.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.analytics.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.analytics.application.event.ParkingSpotClaimedEvent;
import com.parkio.analytics.application.event.PointsDeductedEvent;
import com.parkio.analytics.application.event.PointsEarnedEvent;
import com.parkio.analytics.domain.DailyPointsRefunds;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Refund counting and claim undo on the migrated schema: the daily refund upsert, and a replay after the
 * inbox row is gone, which the raw row's unique source event id refuses with the whole transaction rolled
 * back, so nothing is counted twice.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class PointsRefundAndClaimUndoPostgresIT {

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

    @Autowired private AnalyticsApplicationService service;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void refundsAreCountedPerDayOnceEvenAfterTheInboxRowIsGone() {
        Instant at = Instant.parse("2026-03-10T09:00:00Z");
        UUID user = UUID.randomUUID();
        PointsEarnedEvent refund = new PointsEarnedEvent(UUID.randomUUID(), user, 20, "PENALTY_FAKE", 120,
                UUID.randomUUID(), at, true);
        service.handlePointsEarned(refund);
        service.handlePointsEarned(new PointsEarnedEvent(UUID.randomUUID(), user, 5, "PENALTY_SPAM", 125,
                UUID.randomUUID(), at, true));
        service.handlePointsDeducted(new PointsDeductedEvent(UUID.randomUUID(), user, 10, "PARKING_CLAIMED", 115,
                UUID.randomUUID(), at, true));

        jdbc.update("DELETE FROM inbox_events WHERE id = ?", refund.eventId());
        assertThatThrownBy(() -> service.handlePointsEarned(refund))
                .isInstanceOf(DataIntegrityViolationException.class);

        assertThat(service.getDailyPointsRefunds(LocalDate.parse("2026-03-01"), LocalDate.parse("2026-03-31")))
                .containsExactly(new DailyPointsRefunds(LocalDate.parse("2026-03-10"), 2, 25, 1, 10));
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM daily_analytics_snapshots WHERE snapshot_date = DATE '2026-03-10'", Long.class))
                .isZero();
    }

    @Test
    void anUndoReplayedAfterTheInboxRowIsGoneTakesNoSecondClaimOut() {
        Instant claimedAt = Instant.parse("2026-04-02T10:00:00Z");
        UUID spot = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, UUID.randomUUID(),
                claimer, claimedAt));
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), claimedAt));
        ParkingSpotClaimUndoneEvent undo = new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot,
                UUID.randomUUID(), claimer, claimedAt, claimedAt.plusSeconds(120));

        service.handleParkingSpotClaimUndone(undo);
        jdbc.update("DELETE FROM inbox_events WHERE id = ?", undo.eventId());
        assertThatThrownBy(() -> service.handleParkingSpotClaimUndone(undo))
                .isInstanceOf(DataIntegrityViolationException.class);

        assertThat(jdbc.queryForObject("""
                SELECT event_count FROM daily_analytics_snapshots
                WHERE snapshot_date = DATE '2026-04-02' AND metric_type = 'PARKING_CLAIMED'
                """, Long.class)).isEqualTo(1);
    }
}
