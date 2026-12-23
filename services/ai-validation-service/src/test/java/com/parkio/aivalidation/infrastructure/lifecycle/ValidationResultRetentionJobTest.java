package com.parkio.aivalidation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/** Old results go with their child rows, in batches; younger results stay; dry run removes nothing. */
class ValidationResultRetentionJobTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");

    private final DriverManagerDataSource dataSource = new DriverManagerDataSource(
            "jdbc:h2:mem:results-retention-" + UUID.randomUUID() + ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1");
    private final JdbcTemplate jdbc = new JdbcTemplate(dataSource);

    @BeforeEach
    void schema() {
        jdbc.execute("CREATE TABLE ai_validation_results (id UUID PRIMARY KEY, created_at TIMESTAMP WITH TIME ZONE)");
        jdbc.execute("CREATE TABLE ai_validation_findings (id UUID PRIMARY KEY, validation_result_id UUID"
                + " REFERENCES ai_validation_results (id))");
        jdbc.execute("CREATE TABLE vehicle_fit_estimates (id UUID PRIMARY KEY, validation_result_id UUID"
                + " REFERENCES ai_validation_results (id))");
    }

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<ValidationResultRetentionJob> jobs = new ArrayList<>();

    private ValidationResultRetentionJob job(boolean dryRun, int batchSize, int maxBatches) {
        ValidationResultRetentionJob job = new ValidationResultRetentionJob(jdbc,
                new DataSourceTransactionManager(dataSource), Clock.fixed(NOW, ZoneOffset.UTC), meters, true, dryRun,
                Duration.ofDays(90), batchSize, maxBatches);
        jobs.add(job);
        return job;
    }

    @Test
    void dryRunCountsAndRemovesNothing() {
        for (int i = 0; i < 3; i++) {
            result(NOW.minus(Duration.ofDays(100)).plusSeconds(i));
        }
        result(NOW.minus(Duration.ofDays(89)));

        job(true, 2, 50).runIfEnabled();

        assertThat(meters.get("parkio.ai_validation.result_retention.dry_run_candidates").gauge().value())
                .isEqualTo(3.0);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ai_validation_results", Integer.class)).isEqualTo(4);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ai_validation_findings", Integer.class)).isEqualTo(8);
    }

    @Test
    void oldResultsGoWithTheirRowsAndYoungerOnesStay() {
        for (int i = 0; i < 5; i++) {
            result(NOW.minus(Duration.ofDays(100)).plusSeconds(i));
        }
        UUID young = result(NOW.minus(Duration.ofDays(89)));

        int removed = job(false, 2, 50).purge();

        assertThat(removed).isEqualTo(5);
        assertThat(jdbc.queryForList("SELECT id FROM ai_validation_results", UUID.class)).containsExactly(young);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ai_validation_findings", Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM vehicle_fit_estimates", Integer.class)).isEqualTo(1);
    }

    @Test
    void aRunStopsAfterItsBatches() {
        for (int i = 0; i < 5; i++) {
            result(NOW.minus(Duration.ofDays(100)).plusSeconds(i));
        }

        assertThat(job(false, 2, 1).purge()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ai_validation_results", Integer.class)).isEqualTo(3);
    }

    private UUID result(Instant createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO ai_validation_results (id, created_at) VALUES (?, ?)", id, Timestamp.from(createdAt));
        jdbc.update("INSERT INTO ai_validation_findings (id, validation_result_id) VALUES (?, ?)", UUID.randomUUID(), id);
        jdbc.update("INSERT INTO ai_validation_findings (id, validation_result_id) VALUES (?, ?)", UUID.randomUUID(), id);
        jdbc.update("INSERT INTO vehicle_fit_estimates (id, validation_result_id) VALUES (?, ?)", UUID.randomUUID(), id);
        return id;
    }
}
