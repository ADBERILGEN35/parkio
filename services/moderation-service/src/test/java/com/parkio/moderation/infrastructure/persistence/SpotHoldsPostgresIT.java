package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.AppealSettings;
import com.parkio.moderation.application.port.SpotHolds;
import com.parkio.moderation.application.port.SpotHolds.AskedSpot;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** What moderation still needs of a spot (D-C4), on the real schema and with synthetic data only. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class SpotHoldsPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-22T00:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static JdbcTemplate jdbc;

    private final SpotHolds holds = new SpotHoldsAdapter(jdbc,
            new AppealSettings(Duration.ofDays(30), true), Clock.fixed(NOW, ZoneOffset.UTC));

    @BeforeAll
    static void migrate() {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
    }

    @BeforeEach
    void clean() {
        jdbc.execute("TRUNCATE appeals, moderation_cases, media_spot_links CASCADE");
    }

    @ParameterizedTest
    @CsvSource({
            "OPEN,,true", "IN_REVIEW,,true",
            "RESOLVED,29,true", "RESOLVED,31,false",
            "REJECTED,29,true", "REJECTED,31,false",
            "EXPIRED,31,false"})
    void aSpotIsHeldByAWaitingCaseAndByADecisionInsideTheAppealWindow(String status, Integer closedDaysAgo,
                                                                       boolean held) {
        UUID spot = UUID.randomUUID();
        UUID spotOfAPhoto = UUID.randomUUID();
        UUID photo = UUID.randomUUID();
        // From before V16: moderation has no link, only the question says whose photo it is.
        UUID spotOfAnUnlinkedPhoto = UUID.randomUUID();
        UUID unlinkedPhoto = UUID.randomUUID();
        jdbc.update("INSERT INTO media_spot_links (media_id, parking_spot_id) VALUES (?, ?)", photo, spotOfAPhoto);
        caseAbout("PARKING_SPOT", spot, status, closedDaysAgo);
        caseAbout("MEDIA", photo, status, closedDaysAgo);
        caseAbout("MEDIA", unlinkedPhoto, status, closedDaysAgo);
        // The waiting cases of another spot and another photo hold none of them.
        caseAbout("PARKING_SPOT", UUID.randomUUID(), "OPEN", null);
        caseAbout("MEDIA", UUID.randomUUID(), "OPEN", null);

        assertThat(holds.heldSpots(List.of(new AskedSpot(spot, UUID.randomUUID()), new AskedSpot(spotOfAPhoto, null),
                new AskedSpot(spotOfAnUnlinkedPhoto, unlinkedPhoto))))
                .containsExactlyInAnyOrderElementsOf(
                        held ? List.of(spot, spotOfAPhoto, spotOfAnUnlinkedPhoto) : List.of());
    }

    @Test
    void anOpenAppealHoldsItsSpotLongAfterTheWindowAndADecidedOneDoesNot() {
        UUID waiting = UUID.randomUUID();
        UUID decided = UUID.randomUUID();
        appeal(caseAbout("PARKING_SPOT", waiting, "RESOLVED", 200), "OPEN");
        appeal(caseAbout("PARKING_SPOT", decided, "RESOLVED", 200), "REJECTED");

        assertThat(holds.heldSpots(List.of(new AskedSpot(waiting, null), new AskedSpot(decided, null))))
                .containsExactly(waiting);
    }

    /** An EXPIRED case has no resolution time: its last update counts. */
    @Test
    void aCaseThatExpiredRecentlyHoldsItsSpot() {
        UUID spot = UUID.randomUUID();
        UUID id = caseAbout("PARKING_SPOT", spot, "EXPIRED", null);
        jdbc.update("UPDATE moderation_cases SET updated_at = ? WHERE id = ?", daysAgo(5), id);

        assertThat(holds.heldSpots(List.of(new AskedSpot(spot, null)))).containsExactly(spot);
    }

    @Test
    void aSpotModerationNeverHeardOfIsNotHeld() {
        assertThat(holds.heldSpots(List.of(new AskedSpot(UUID.randomUUID(), UUID.randomUUID())))).isEmpty();
        assertThat(holds.heldSpots(List.of())).isEmpty();
    }

    private static UUID caseAbout(String targetType, UUID target, String status, Integer closedDaysAgo) {
        UUID id = UUID.randomUUID();
        Timestamp closedAt = closedDaysAgo == null ? null : daysAgo(closedDaysAgo);
        jdbc.update("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              opened_at, updated_at, resolved_at)
                VALUES (?, ?, ?, 'ILLEGAL_OR_RISKY', 'HIGH', ?, 1, ?, ?, ?)
                """, id, targetType, target, status, daysAgo(300), closedAt != null ? closedAt : daysAgo(300),
                closedAt);
        return id;
    }

    private static void appeal(UUID caseId, String status) {
        jdbc.update("INSERT INTO appeals (id, appeal_user_id, case_id, status, created_at) VALUES (?, ?, ?, ?, ?)",
                UUID.randomUUID(), UUID.randomUUID(), caseId, status, daysAgo(190));
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(Duration.ofDays(days)));
    }
}
