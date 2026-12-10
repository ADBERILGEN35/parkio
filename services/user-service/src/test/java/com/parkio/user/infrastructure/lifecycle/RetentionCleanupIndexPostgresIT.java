package com.parkio.user.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The retention job's batch selects can be answered from an index instead of a scan and sort of the
 * whole table. Sequential scans are switched off so the planner shows whether an index exists at all.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionCleanupIndexPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @BeforeAll
    static void migrate() {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
    }

    @Test
    void theInboxBatchUsesAnIndexOnProcessedAt() throws Exception {
        String plan = plan("SELECT id FROM inbox_events WHERE processed_at < now() ORDER BY processed_at LIMIT 500");

        assertThat(plan).contains("idx_inbox_events_processed_at");
    }

    @Test
    void theOutboxBatchUsesAnIndexOnCreatedAtOfPublishedRows() throws Exception {
        String plan = plan("SELECT id FROM outbox_events WHERE published = true AND created_at < now()"
                + " ORDER BY created_at LIMIT 500");

        assertThat(plan).contains("idx_outbox_events_published_created_at");
    }

    @Test
    void theTrustHistoryBatchUsesAnIndexOnOccurredAt() throws Exception {
        String plan = plan("SELECT id FROM user_trust_score_history WHERE occurred_at < now()"
                + " ORDER BY occurred_at LIMIT 1000");

        assertThat(plan).contains("idx_user_trust_score_history_occurred_at");
    }

    private static String plan(String query) throws Exception {
        try (Connection connection = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement statement = connection.createStatement()) {
            statement.execute("SET enable_seqscan = off");
            StringBuilder plan = new StringBuilder();
            try (ResultSet rows = statement.executeQuery("EXPLAIN " + query)) {
                while (rows.next()) {
                    plan.append(rows.getString(1)).append('\n');
                }
            }
            return plan.toString();
        }
    }
}
