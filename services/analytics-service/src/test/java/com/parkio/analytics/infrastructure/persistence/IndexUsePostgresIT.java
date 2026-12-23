package com.parkio.analytics.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.analytics.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.util.Arrays;
import java.util.List;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Query;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Which index answers which statement, on synthetic tables in which reading everything is the wrong plan. The
 * tables are filled at V16, so the migrations after it run on a used database, as they do on a deploy.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class IndexUsePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateFilledTables() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        jdbc = new JdbcTemplate(dataSource);
        migrateTo(dataSource, "16");
        jdbc.execute("""
                INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, occurred_at,
                                           published, dead_lettered, acknowledged_deadletter, acknowledged_at, created_at)
                SELECT gen_random_uuid(), 'Synthetic', gen_random_uuid(), 'IndexUse', '{}', now() - n * interval '20 seconds',
                       n > 30, n <= 20, n <= 10, CASE WHEN n <= 10 THEN now() END, now() - n * interval '20 seconds'
                FROM generate_series(1, 20000) n""");
        jdbc.execute("""
                INSERT INTO daily_analytics_snapshots (id, snapshot_date, metric_type)
                SELECT gen_random_uuid(), current_date - n / 12, 'METRIC_' || n % 12 FROM generate_series(1, 9000) n""");
        jdbc.execute("""
                INSERT INTO user_analytics_snapshots (id, user_id, metric_type)
                SELECT gen_random_uuid(), md5('user' || n / 6)::uuid, 'METRIC_' || n % 6
                FROM generate_series(1, 20000) n""");
        jdbc.execute("ANALYZE");
        migrateTo(dataSource, "latest");
    }

    @Test
    void everyOutboxQueryOfTheRelayAndTheGaugesReadsAnIndex() {
        List<String> queries = Arrays.stream(OutboxEventJpaRepository.class.getDeclaredMethods())
                .map(method -> method.getAnnotation(Query.class))
                .filter(query -> query != null && query.value().contains("outbox_events"))
                .map(query -> query.value().replace(":limit", "100"))
                .toList();

        assertThat(queries).hasSize(5).allSatisfy(query ->
                assertThat(plan(query)).as(query).doesNotContain("Seq Scan"));
        // The backlog count, as Hibernate derives it from the method's name. Here the index that other services
        // no longer need serves the relay and this count.
        assertThat(plan("SELECT count(id) FROM outbox_events WHERE NOT published AND NOT dead_lettered"))
                .contains("idx_outbox_events_unpublished");
        assertThat(plan("SELECT COUNT(*) FROM outbox_events WHERE dead_lettered = true AND acknowledged_deadletter = true"))
                .contains("idx_outbox_events_acknowledged_deadletter_age");
    }

    @Test
    void theIndexesNoQueryNeedsAreGoneAndTheirQueriesReadTheUniqueOnes() {
        assertThat(jdbc.queryForList("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'", String.class))
                .doesNotContain("idx_analytics_events_metric", "idx_daily_analytics_snapshots_date",
                        "idx_user_analytics_snapshots_user");
        // DailyAnalyticsSnapshotJpaRepository: a range of days in the order of the unique index.
        assertThat(plan("SELECT * FROM daily_analytics_snapshots"
                + " WHERE snapshot_date BETWEEN current_date - 30 AND current_date ORDER BY snapshot_date, metric_type"))
                .contains("uq_daily_analytics_snapshots")
                .doesNotContain("Seq Scan");
        // UserAnalyticsSnapshotJpaRepository.findByUserId, and the deletion of an account.
        String oneUser = " FROM user_analytics_snapshots WHERE user_id = md5('user7')::uuid";
        assertThat(plan("SELECT *" + oneUser)).contains("uq_user_analytics_snapshots").doesNotContain("Seq Scan");
        assertThat(plan("DELETE" + oneUser)).contains("uq_user_analytics_snapshots").doesNotContain("Seq Scan");
    }

    private static String plan(String statement) {
        return String.join("\n", jdbc.queryForList("EXPLAIN " + statement, String.class));
    }

    private static void migrateTo(DriverManagerDataSource dataSource, String version) {
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").target(version).load().migrate();
    }
}
