package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.output.MigrateResult;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * V21 (NOTIF-05, NOTIF-07) on PostgreSQL, as V20 is tested: it applies to a populated schema; the age indexes an
 * operator created CONCURRENTLY before the deploy, as its header recommends for large tables, are kept; and its DO
 * block refuses an index or a column of those names that cannot serve.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionIndexMigrationPostgresIT {

    private static final String NOTIFICATIONS_INDEX = "idx_notifications_created_at";
    private static final String ATTEMPTS_INDEX = "idx_nda_created_at";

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
    void v21AppliesToAPopulatedSchema() {
        JdbcTemplate populated = new JdbcTemplate(databaseAtV20("retention_indexes_populated"));
        populated.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at)
                SELECT gen_random_uuid(), gen_random_uuid(), 'SYSTEM', 'PUSH', 'Synthetic', 'Synthetic body', 'SENT',
                       now() - n * interval '1 hour'
                FROM generate_series(1, 2000) AS n""");
        populated.update("""
                INSERT INTO notification_delivery_attempts (id, notification_id, user_id, channel, status, created_at)
                SELECT gen_random_uuid(), id, user_id, 'PUSH', 'SENT', created_at FROM notifications""");

        MigrateResult result = migrateTo21(populated);

        assertThat(result.success).isTrue();
        assertThat(result.migrationsExecuted).isEqualTo(1);
        assertThat(indexDefinitions(populated)).containsExactly(
                "CREATE INDEX " + ATTEMPTS_INDEX + " ON public.notification_delivery_attempts USING btree (created_at)",
                "CREATE INDEX " + NOTIFICATIONS_INDEX + " ON public.notifications USING btree (created_at)");
        assertThat(populated.queryForObject(
                "SELECT COUNT(*) FROM notification_delivery_attempts WHERE receipt_checked_at IS NULL", Long.class))
                .isEqualTo(2000);
    }

    /** The header's operator path: the same indexes built CONCURRENTLY before the deploy stay, not built again. */
    @Test
    void indexesCreatedConcurrentlyBeforeTheDeployAreKept() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV20("retention_indexes_concurrently"));
        database.execute("CREATE INDEX CONCURRENTLY " + NOTIFICATIONS_INDEX + " ON notifications (created_at)");
        database.execute("CREATE INDEX CONCURRENTLY " + ATTEMPTS_INDEX + " ON notification_delivery_attempts (created_at)");
        List<Long> before = indexOids(database);

        MigrateResult result = migrateTo21(database);

        assertThat(result.success).isTrue();
        assertThat(indexOids(database)).isEqualTo(before);
    }

    @Test
    void anAgeIndexDefinedOtherwiseStopsTheMigration() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV20("retention_indexes_other_index"));
        database.execute("CREATE INDEX " + NOTIFICATIONS_INDEX + " ON notifications (user_id, created_at)");

        assertThatThrownBy(() -> migrateTo21(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(NOTIFICATIONS_INDEX + " is not a valid btree index on notifications (created_at)");
    }

    @Test
    void anAttemptAgeIndexDefinedOtherwiseStopsTheMigration() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV20("retention_indexes_other_attempt_index"));
        database.execute("CREATE INDEX " + ATTEMPTS_INDEX + " ON notification_delivery_attempts (updated_at)");

        assertThatThrownBy(() -> migrateTo21(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(
                        ATTEMPTS_INDEX + " is not a valid btree index on notification_delivery_attempts (created_at)");
    }

    @Test
    void aReceiptColumnOfAnotherTypeStopsTheMigration() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV20("retention_indexes_other_column"));
        database.execute("ALTER TABLE notification_delivery_attempts ADD COLUMN receipt_checked_at TEXT");

        assertThatThrownBy(() -> migrateTo21(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(
                        "notification_delivery_attempts.receipt_checked_at is not a nullable timestamptz column");
    }

    private static List<String> indexDefinitions(JdbcTemplate database) {
        return database.queryForList("SELECT indexdef FROM pg_indexes WHERE indexname IN (?, ?) ORDER BY indexname",
                String.class, NOTIFICATIONS_INDEX, ATTEMPTS_INDEX);
    }

    private static List<Long> indexOids(JdbcTemplate database) {
        return database.queryForList("SELECT to_regclass(name)::oid::bigint FROM unnest(ARRAY[?, ?]) AS name",
                Long.class, NOTIFICATIONS_INDEX, ATTEMPTS_INDEX);
    }

    /** A new database in the container, migrated to V20, the version before. */
    private static DriverManagerDataSource databaseAtV20(String name) {
        admin.execute("CREATE DATABASE " + name);
        DriverManagerDataSource database = new DriverManagerDataSource(
                "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + name,
                POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(database).locations("classpath:db/migration").target("20").load().migrate();
        return database;
    }

    /** V21 only, so the assertions stay true when later migrations arrive. */
    private static MigrateResult migrateTo21(JdbcTemplate database) {
        return Flyway.configure().dataSource(database.getDataSource()).locations("classpath:db/migration")
                .target("21").load().migrate();
    }
}
