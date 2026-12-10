package com.parkio.user.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/** The trust-history retention job on synthetic rows: dry run by default, then batch-limited and restartable. */
class TrustHistoryRetentionJobTest {

    private static final Instant NOW = Instant.parse("2026-12-10T03:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final Duration RETENTION = Duration.parse("P365D");
    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000e001");

    private JdbcTemplate jdbc;

    @BeforeEach
    void syntheticHistory() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                "jdbc:h2:mem:trust-history-" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1", "sa", "");
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("""
                CREATE TABLE user_trust_score_history (
                    id UUID PRIMARY KEY,
                    user_profile_id UUID NOT NULL,
                    previous_score INT,
                    new_score INT NOT NULL,
                    reason VARCHAR(64) NOT NULL,
                    occurred_at TIMESTAMP WITH TIME ZONE NOT NULL,
                    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
                )
                """);
        for (int i = 0; i < 5; i++) {
            insert(NOW.minus(RETENTION).minus(Duration.ofDays(1 + i)));
        }
        insert(NOW.minus(RETENTION).plusSeconds(60));
        insert(NOW.minus(Duration.ofDays(3)));
    }

    @AfterEach
    void drop() {
        jdbc.execute("DROP ALL OBJECTS");
    }

    @Test
    void theDefaultDryRunCountsReportsAndDeletesNothing() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        TrustHistoryRetentionJob job = job(registry, true, true, 2, 10);

        assertThat(job.run()).isEqualTo(5);

        assertThat(rows()).isEqualTo(7);
        assertThat(registry.get(TrustHistoryRetentionJob.DRY_RUN_CANDIDATES).gauge().value()).isEqualTo(5.0);
    }

    @Test
    void aRunDeletesAtMostItsBatchesAndTheNextRunContinues() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        TrustHistoryRetentionJob job = job(registry, true, false, 2, 1);

        assertThat(job.run()).isEqualTo(2);
        assertThat(rows()).isEqualTo(5);
        assertThat(job.run()).isEqualTo(2);
        assertThat(job.run()).isEqualTo(1);
        assertThat(job.run()).isZero();

        assertThat(rows()).isEqualTo(2);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM user_trust_score_history WHERE occurred_at < ?", Long.class,
                Timestamp.from(NOW.minus(RETENTION)))).isZero();
        assertThat(registry.get(TrustHistoryRetentionJob.DRY_RUN_CANDIDATES).gauge().value()).isZero();
    }

    @Test
    void severalBatchesInOneRunStopWhenNothingIsLeft() {
        TrustHistoryRetentionJob job = job(new SimpleMeterRegistry(), true, false, 2, 10);

        assertThat(job.run()).isEqualTo(5);
        assertThat(rows()).isEqualTo(2);
    }

    @Test
    void aDisabledJobDoesNothing() {
        TrustHistoryRetentionJob job = job(new SimpleMeterRegistry(), false, false, 2, 10);

        assertThat(job.run()).isZero();
        assertThat(rows()).isEqualTo(7);
    }

    private TrustHistoryRetentionJob job(SimpleMeterRegistry registry, boolean enabled, boolean dryRun,
                                         int batchSize, int maxBatches) {
        return new TrustHistoryRetentionJob(jdbc, CLOCK, registry, enabled, dryRun, RETENTION, batchSize, maxBatches);
    }

    private void insert(Instant occurredAt) {
        jdbc.update("""
                INSERT INTO user_trust_score_history (id, user_profile_id, previous_score, new_score, reason, occurred_at)
                VALUES (?, ?, 90, 95, 'SYNTHETIC', ?)
                """, UUID.randomUUID(), PROFILE, Timestamp.from(occurredAt));
    }

    private long rows() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM user_trust_score_history", Long.class);
    }
}
