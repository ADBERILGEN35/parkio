package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.notification.application.port.NotificationRepository;
import java.util.List;
import java.util.Map;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.stream.Stream;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.output.MigrateResult;
import org.hibernate.cfg.AvailableSettings;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The unread count on PostgreSQL, with the Flyway schema: it counts the user's notifications with any status but
 * READ, past the 50 the list returns, and the statement Hibernate sends reads {@code idx_notifications_user_status}
 * (V19) alone, with a custom and with a generic plan. V19 applies to an empty and to a populated schema.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class NotificationUnreadCountPostgresIT {

    private static final String INDEX = "idx_notifications_user_status";
    private static final Queue<String> STATEMENTS = new ConcurrentLinkedQueue<>();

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

    @TestConfiguration
    static class CaptureStatements {
        @Bean
        HibernatePropertiesCustomizer captureStatements() {
            StatementInspector capture = sql -> {
                STATEMENTS.add(sql);
                return sql;
            };
            return properties -> properties.put(AvailableSettings.STATEMENT_INSPECTOR, capture);
        }
    }

    @Autowired private NotificationRepository notifications;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void unreadCountCountsEveryStatusButReadFromTheIndexAlone() {
        // 40 000 notifications of 2 000 other users, four in five of them read; the user's 75 unread and 30 read.
        insertNotifications(jdbc, 40_000);
        UUID user = UUID.randomUUID();
        insertNotificationsOf(jdbc, user, "SENT", 60);
        insertNotificationsOf(jdbc, user, "PENDING", 10);
        insertNotificationsOf(jdbc, user, "FAILED", 5);
        insertNotificationsOf(jdbc, user, "READ", 30);
        // Sets the visibility map as autovacuum would, so an index-only scan needs no heap fetch.
        jdbc.execute("VACUUM ANALYZE notifications");

        STATEMENTS.clear();
        assertThat(notifications.countUnreadByUserId(user)).isEqualTo(75);
        assertThat(notifications.countUnreadByUserId(UUID.randomUUID())).isZero();
        String count = STATEMENTS.stream()
                .filter(sql -> sql.startsWith("select count(*) from notifications"))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no unread count captured in " + STATEMENTS));
        // Its one parameter is the user id; READ is a literal.
        assertThat(count.chars().filter(c -> c == '?').count()).isEqualTo(1);
        assertThat(count).contains("'READ'");

        Map<String, String> plans = new TransactionTemplate(transactionManager).execute(status -> {
            jdbc.execute("PREPARE unread_count_plan AS " + count.replace("?", "$1"));
            try {
                String execute = "EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF) EXECUTE unread_count_plan('" + user + "')";
                jdbc.execute("SET LOCAL plan_cache_mode = force_custom_plan");
                String custom = String.join("\n", jdbc.queryForList(execute, String.class));
                jdbc.execute("SET LOCAL plan_cache_mode = force_generic_plan");
                String generic = String.join("\n", jdbc.queryForList(execute, String.class));
                return Map.of("custom", custom, "generic", generic);
            } finally {
                jdbc.execute("DEALLOCATE unread_count_plan");
            }
        });
        System.out.println("Unread count as sent: " + count);
        plans.forEach((kind, plan) -> System.out.println("EXPLAIN ANALYZE, " + kind + " plan:\n" + plan));

        for (String plan : plans.values()) {
            assertThat(plan).contains("Index Only Scan using " + INDEX, "Heap Fetches: 0")
                    .doesNotContain("Seq Scan");
        }
    }

    @Test
    void indexMigrationAppliesToAPopulatedSchema() {
        DriverManagerDataSource populated = databaseAtV18("notifications_populated");
        JdbcTemplate populatedJdbc = new JdbcTemplate(populated);
        insertNotifications(populatedJdbc, 5_000);

        MigrateResult result = migrateTo19(populated);

        assertThat(result.success).isTrue();
        assertThat(result.migrationsExecuted).isEqualTo(1);
        assertThat(result.targetSchemaVersion).isEqualTo("19");
        assertThat(populatedJdbc.queryForObject("SELECT indexdef FROM pg_indexes WHERE indexname = ?",
                String.class, INDEX))
                .isEqualTo("CREATE INDEX " + INDEX + " ON public.notifications USING btree (user_id, status)");
        assertThat(populatedJdbc.queryForObject(
                "SELECT indisvalid AND indisready FROM pg_index WHERE indexrelid = ?::regclass",
                Boolean.class, INDEX)).isTrue();
        assertThat(populatedJdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(5_000);
        // The list's index stays.
        assertThat(populatedJdbc.queryForObject("SELECT COUNT(*) FROM pg_indexes WHERE indexname = ?",
                Long.class, "idx_notifications_user")).isEqualTo(1);
    }

    /** The path V19 leaves open for a large table: the same index, built CONCURRENTLY before the deploy. */
    @Test
    void anEqualIndexBuiltBeforehandIsKept() {
        DriverManagerDataSource database = databaseAtV18("notifications_prebuilt");
        JdbcTemplate prebuilt = new JdbcTemplate(database);
        insertNotifications(prebuilt, 1_000);
        prebuilt.execute("CREATE INDEX CONCURRENTLY " + INDEX + " ON notifications (user_id, status)");
        Long before = prebuilt.queryForObject("SELECT ?::regclass::oid", Long.class, INDEX);

        MigrateResult result = migrateTo19(database);

        assertThat(result.migrationsExecuted).isEqualTo(1);
        assertThat(prebuilt.queryForObject("SELECT ?::regclass::oid", Long.class, INDEX)).isEqualTo(before);
    }

    static Stream<Arguments> unusableIndexesOfThatName() {
        return Stream.of(
                // What a failed CREATE INDEX CONCURRENTLY leaves behind (set directly; the container user is a
                // superuser).
                Arguments.of("invalid", List.of(
                        "CREATE INDEX " + INDEX + " ON notifications (user_id, status)",
                        "UPDATE pg_index SET indisvalid = false WHERE indexrelid = '" + INDEX + "'::regclass")),
                Arguments.of("another definition", List.of(
                        "CREATE INDEX " + INDEX + " ON notifications (user_id)")),
                Arguments.of("columns swapped", List.of(
                        "CREATE INDEX " + INDEX + " ON notifications (status, user_id)")),
                Arguments.of("partial", List.of(
                        "CREATE INDEX " + INDEX + " ON notifications (user_id, status) WHERE status <> 'READ'")));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("unusableIndexesOfThatName")
    void anUnusableIndexOfThatNameStopsTheMigration(String kind, List<String> setup) {
        DriverManagerDataSource database = databaseAtV18("notifications_" + kind.replace(' ', '_'));
        JdbcTemplate prebuilt = new JdbcTemplate(database);
        setup.forEach(prebuilt::execute);

        assertThatThrownBy(() -> migrateTo19(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(INDEX + " is not a valid btree index on notifications (user_id, status)");
        assertThat(Flyway.configure().dataSource(database).locations("classpath:db/migration").load()
                .info().current().getVersion().getVersion()).isEqualTo("18");
    }

    /** A new database in the container, migrated to V18, the version before the index. */
    private DriverManagerDataSource databaseAtV18(String name) {
        jdbc.execute("CREATE DATABASE " + name);
        DriverManagerDataSource database = new DriverManagerDataSource(
                "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + name,
                POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(database).locations("classpath:db/migration").target("18").load().migrate();
        return database;
    }

    /** V19 only, so the assertions stay true when later migrations arrive. */
    private static MigrateResult migrateTo19(DriverManagerDataSource database) {
        return Flyway.configure().dataSource(database).locations("classpath:db/migration").target("19").load()
                .migrate();
    }

    /** {@code count} notifications of 2 000 users, a minute apart; every fifth is unread. */
    private static void insertNotifications(JdbcTemplate jdbc, int count) {
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at, read_at)
                SELECT gen_random_uuid(),
                       ('00000000-0000-4000-8000-' || lpad((n % 2000)::text, 12, '0'))::uuid,
                       'SYSTEM', 'IN_APP', 'Parkio', 'Parkio',
                       CASE WHEN n % 5 = 0 THEN 'SENT' ELSE 'READ' END,
                       now() - n * interval '1 minute',
                       CASE WHEN n % 5 = 0 THEN NULL ELSE now() END
                FROM generate_series(1, ?) AS n""", count);
    }

    private static void insertNotificationsOf(JdbcTemplate jdbc, UUID userId, String status, int count) {
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at, read_at)
                SELECT gen_random_uuid(), CAST(? AS uuid), 'SYSTEM', 'IN_APP', 'Parkio', 'Parkio',
                       CAST(? AS varchar), now() - n * interval '1 minute',
                       CASE WHEN CAST(? AS varchar) = 'READ' THEN now() END
                FROM generate_series(1, ?) AS n""", userId, status, status, count);
    }
}
