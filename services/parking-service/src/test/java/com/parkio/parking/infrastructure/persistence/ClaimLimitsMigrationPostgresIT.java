package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** V66 on a database with records from before it: the claims of the last day count from the first request on. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ClaimLimitsMigrationPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    private final JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(
            POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));

    @Test
    void theClaimsOfTheLastDayAreCopiedFromTheirRecords() {
        flyway("64").migrate();
        Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        UUID driver = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID open = record(driver, spot, now.minus(Duration.ofMinutes(3)), null, null);
        UUID kept = record(driver, UUID.randomUUID(), now.minus(Duration.ofHours(23)), now.minus(Duration.ofHours(1)), null);
        Instant undone = now.minus(Duration.ofHours(5));
        UUID givenBack = record(driver, UUID.randomUUID(), undone.minusSeconds(60), undone, undone);
        record(driver, UUID.randomUUID(), now.minus(Duration.ofHours(25)), now.minus(Duration.ofHours(24)), null);
        record(driver, null, now.minus(Duration.ofHours(3)), now.minus(Duration.ofHours(2)), null);

        flyway("latest").migrate();

        assertThat(jdbc.queryForList("SELECT id FROM parking_spot_claims", UUID.class))
                .containsExactlyInAnyOrder(open, kept, givenBack);
        assertThat(jdbc.queryForMap("SELECT user_id, spot_id, claimed_at, given_back_at FROM parking_spot_claims "
                + "WHERE id = ?", open))
                .containsEntry("user_id", driver)
                .containsEntry("spot_id", spot)
                .containsEntry("claimed_at", Timestamp.from(now.minus(Duration.ofMinutes(3))))
                .containsEntry("given_back_at", null);
        assertThat(jdbc.queryForList("SELECT given_back_at FROM parking_spot_claims WHERE given_back_at IS NOT NULL",
                Timestamp.class)).containsExactly(Timestamp.from(undone));
        // The image before this release writes spots without the column.
        assertThat(jdbc.queryForMap("SELECT is_nullable, column_default FROM information_schema.columns "
                + "WHERE table_name = 'parking_spots' AND column_name = 'end_reason'"))
                .containsEntry("is_nullable", "YES")
                .containsEntry("column_default", null);
    }

    private UUID record(UUID user, UUID claimedSpot, Instant startedAt, Instant endedAt, Instant undoneAt) {
        UUID id = UUID.randomUUID();
        String status = endedAt == null ? "ACTIVE" : undoneAt == null ? "COMPLETED" : "CANCELLED";
        String ending = endedAt == null ? null : "MANUAL";
        jdbc.update("""
                INSERT INTO parking_sessions (id, user_id, status, parking_source, started_at, ended_at, latitude,
                    longitude, last_confirmed_at, completion_type, completion_reason, created_at, updated_at,
                    community_spot_id, claim_undone_at)
                VALUES (?, ?, ?, ?, ?, ?, 41.0, 29.0, ?, ?, ?, ?, ?, ?, ?)
                """, id, user, status, claimedSpot == null ? "MANUAL" : "COMMUNITY", timestamp(startedAt),
                timestamp(endedAt), timestamp(startedAt), ending, ending, timestamp(startedAt), timestamp(startedAt),
                claimedSpot, timestamp(undoneAt));
        return id;
    }

    private static Timestamp timestamp(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }

    private static Flyway flyway(String target) {
        return Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration").target(target).load();
    }
}
