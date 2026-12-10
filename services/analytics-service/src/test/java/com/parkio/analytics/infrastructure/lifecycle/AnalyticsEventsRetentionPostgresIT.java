package com.parkio.analytics.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The raw analytics events purge on the migrated schema, with synthetic rows: the dry run counts and keeps
 * everything, the purge deletes only rows stored before the cutoff, in batches, and a second run deletes
 * nothing more.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class AnalyticsEventsRetentionPostgresIT {

    private static final Instant NOW = Instant.now().truncatedTo(ChronoUnit.SECONDS);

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

    @Autowired private JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM analytics_events");
    }

    @Test
    void theMigrationCreatesTheIndexThePurgeUses() {
        assertThat(jdbc.queryForObject(
                "SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_analytics_events_created_at'", String.class))
                .contains("(created_at)");
    }

    @Test
    void dryRunThenPurgeInBatchesThenNothingMore() {
        insert(2_500, NOW.minus(Duration.ofDays(46)));
        insert(3, NOW.minus(Duration.ofDays(44)));

        SimpleMeterRegistry dryRunMetrics = new SimpleMeterRegistry();
        RetentionCleanupJob dryRun = job(true, dryRunMetrics);
        assertThat(dryRun.cleanupAnalyticsEvents()).isZero();
        assertThat(dryRun.dryRunCandidates()).isEqualTo(2_500);
        assertThat(dryRunMetrics.get(RetentionCleanupJob.DRY_RUN_CANDIDATES_GAUGE).gauge().value())
                .isEqualTo(2_500.0);
        assertThat(count()).isEqualTo(2_503);

        RetentionCleanupJob purge = job(false, new SimpleMeterRegistry());
        assertThat(purge.cleanupAnalyticsEvents()).isEqualTo(2_500);
        assertThat(count()).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT min(created_at) FROM analytics_events", Timestamp.class).toInstant())
                .isEqualTo(NOW.minus(Duration.ofDays(44)));

        assertThat(purge.cleanupAnalyticsEvents()).isZero();
        assertThat(count()).isEqualTo(3);
    }

    private RetentionCleanupJob job(boolean dryRun, SimpleMeterRegistry registry) {
        return new RetentionCleanupJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC), false, false,
                Duration.ofDays(7), Duration.ofDays(30), 1_000, Duration.ofMinutes(2),
                true, dryRun, Duration.ofDays(45), 1_000, registry);
    }

    private void insert(int rows, Instant storedAt) {
        List<Object[]> batch = new ArrayList<>();
        for (int i = 0; i < rows; i++) {
            batch.add(new Object[] {UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                    Timestamp.from(storedAt), Timestamp.from(storedAt)});
        }
        jdbc.batchUpdate("""
                INSERT INTO analytics_events (id, source_event_id, metric_type, user_id, occurred_at, created_at)
                VALUES (?, ?, 'PARKING_CREATED', ?, ?, ?)
                """, batch);
    }

    private long count() {
        return jdbc.queryForObject("SELECT count(*) FROM analytics_events", Long.class);
    }
}
