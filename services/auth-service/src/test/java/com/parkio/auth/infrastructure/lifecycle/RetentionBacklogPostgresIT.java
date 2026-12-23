package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The clean-up of outbox and inbox on PostgreSQL, with the indexes V37 and V38 give it (EN-6). */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionBacklogPostgresIT {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");
    private static final String INBOX_INDEX = "idx_inbox_events_processed_at";
    private static final String OUTBOX_INDEX = "idx_outbox_events_published_created_at";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static JdbcTemplate admin;

    @BeforeAll
    static void connect() {
        admin = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
    }

    @Test
    void oneRunRemovesABacklogOfSeveralBatchesAndNothingElse() {
        JdbcTemplate database = databaseBeforeTheIndexes("retention_backlog");
        insertOutbox(database, 2500, true, Duration.ofDays(8));
        insertOutbox(database, 40, true, Duration.ofDays(6));
        insertOutbox(database, 30, false, Duration.ofDays(60));
        insertInbox(database, 2500, Duration.ofDays(31));
        insertInbox(database, 20, Duration.ofDays(29));
        migrateTo(database, "38");

        new RetentionCleanupJob(database, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 1000, Duration.ofMinutes(2),
                false, Duration.ofDays(30)).cleanup();

        assertThat(count(database, "outbox_events WHERE published")).isEqualTo(40);
        assertThat(count(database, "outbox_events WHERE NOT published")).isEqualTo(30);
        assertThat(count(database, "inbox_events")).isEqualTo(20);
    }

    @Test
    void theSelectionOfABatchReadsTheIndexes() {
        JdbcTemplate database = databaseBeforeTheIndexes("retention_plan");
        insertOutbox(database, 20_000, true, Duration.ofDays(1));
        insertOutbox(database, 50, true, Duration.ofDays(8));
        insertInbox(database, 20_000, Duration.ofDays(1));
        insertInbox(database, 50, Duration.ofDays(31));
        migrateTo(database, "38");
        database.execute("ANALYZE outbox_events");
        database.execute("ANALYZE inbox_events");

        assertThat(plan(database, "SELECT id FROM outbox_events WHERE published = true AND created_at < ?"
                + " ORDER BY created_at LIMIT 1000", Duration.ofDays(7))).contains(OUTBOX_INDEX);
        assertThat(plan(database, "SELECT id FROM inbox_events WHERE processed_at < ?"
                + " ORDER BY processed_at LIMIT 1000", Duration.ofDays(30))).contains(INBOX_INDEX);
    }

    /** What the migrations recommend for a large table: an index built CONCURRENTLY before the deploy stays. */
    @Test
    void indexesAnOperatorCreatedBeforeTheDeployAreKept() {
        JdbcTemplate database = databaseBeforeTheIndexes("retention_concurrently");
        database.execute("CREATE INDEX CONCURRENTLY " + INBOX_INDEX + " ON inbox_events (processed_at)");
        database.execute("CREATE INDEX CONCURRENTLY " + OUTBOX_INDEX
                + " ON outbox_events (created_at) WHERE published = true");
        List<Long> before = indexOids(database);

        migrateTo(database, "38");

        assertThat(indexOids(database)).isEqualTo(before).doesNotContainNull();
    }

    @Test
    void anIndexOfThatNameThatCannotServeStopsTheMigration() {
        JdbcTemplate inbox = databaseBeforeTheIndexes("retention_other_inbox_index");
        inbox.execute("CREATE INDEX " + INBOX_INDEX + " ON inbox_events (event_type)");
        assertThatThrownBy(() -> migrateTo(inbox, "37"))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(INBOX_INDEX + " is not a valid btree index on inbox_events (processed_at)");

        JdbcTemplate outbox = databaseBeforeTheIndexes("retention_other_outbox_index");
        outbox.execute("CREATE INDEX " + OUTBOX_INDEX + " ON outbox_events (created_at)");
        assertThatThrownBy(() -> migrateTo(outbox, "38"))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(OUTBOX_INDEX + " is not a valid btree index on outbox_events (created_at)");

        // What an interrupted CREATE INDEX CONCURRENTLY leaves behind.
        JdbcTemplate invalid = databaseBeforeTheIndexes("retention_invalid_index");
        invalid.execute("CREATE INDEX " + INBOX_INDEX + " ON inbox_events (processed_at)");
        invalid.update("UPDATE pg_index SET indisvalid = false WHERE indexrelid = to_regclass(?)", INBOX_INDEX);
        assertThatThrownBy(() -> migrateTo(invalid, "37"))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(INBOX_INDEX + " is not a valid btree index");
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

    private static String plan(JdbcTemplate database, String select, Duration age) {
        return String.join("\n", database.queryForList("EXPLAIN " + select, String.class, at(age)));
    }

    private static List<Long> indexOids(JdbcTemplate database) {
        return database.queryForList("SELECT to_regclass(name)::oid::bigint FROM unnest(ARRAY[?, ?]) AS name",
                Long.class, INBOX_INDEX, OUTBOX_INDEX);
    }

    /** A new database in the container, migrated to V36, the version before the two indexes. */
    private static JdbcTemplate databaseBeforeTheIndexes(String name) {
        admin.execute("CREATE DATABASE " + name);
        JdbcTemplate database = new JdbcTemplate(new DriverManagerDataSource(
                "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + name,
                POSTGRES.getUsername(), POSTGRES.getPassword()));
        migrateTo(database, "36");
        return database;
    }

    private static void migrateTo(JdbcTemplate database, String version) {
        Flyway.configure().dataSource(database.getDataSource()).locations("classpath:db/migration")
                .target(version).load().migrate();
    }
}
