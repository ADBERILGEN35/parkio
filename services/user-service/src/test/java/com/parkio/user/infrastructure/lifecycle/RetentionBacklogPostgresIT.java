package com.parkio.user.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The clean-up of outbox and inbox on PostgreSQL when more rows have expired than one batch takes (DB-4). */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionBacklogPostgresIT {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @Test
    void oneRunRemovesABacklogOfSeveralBatchesAndNothingElse() {
        JdbcTemplate database = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
        Flyway.configure().dataSource(database.getDataSource()).locations("classpath:db/migration").load().migrate();
        insertOutbox(database, 2500, true, Duration.ofDays(8));
        insertOutbox(database, 40, true, Duration.ofDays(6));
        insertOutbox(database, 30, false, Duration.ofDays(60));
        insertInbox(database, 2500, Duration.ofDays(31));
        insertInbox(database, 20, Duration.ofDays(29));

        new RetentionCleanupJob(database, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 1000, Duration.ofMinutes(2)).cleanup();

        assertThat(count(database, "outbox_events WHERE published")).isEqualTo(40);
        assertThat(count(database, "outbox_events WHERE NOT published")).isEqualTo(30);
        assertThat(count(database, "inbox_events")).isEqualTo(20);
    }

    private static void insertOutbox(JdbcTemplate database, int rows, boolean published, Duration age) {
        database.update("""
                INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, occurred_at,
                                           published, created_at)
                SELECT gen_random_uuid(), 'Synthetic', gen_random_uuid(), 'RetentionTest', '{}', ?, ?, ?
                FROM generate_series(1, ?)""", at(age), published, at(age), rows);
    }

    private static void insertInbox(JdbcTemplate database, int rows, Duration age) {
        database.update("INSERT INTO inbox_events (id, event_type, processed_at)"
                + " SELECT gen_random_uuid(), 'RetentionTest', ? FROM generate_series(1, ?)", at(age), rows);
    }

    private static Timestamp at(Duration age) {
        return Timestamp.from(NOW.minus(age));
    }

    private static long count(JdbcTemplate database, String rows) {
        return database.queryForObject("SELECT COUNT(*) FROM " + rows, Long.class);
    }
}
