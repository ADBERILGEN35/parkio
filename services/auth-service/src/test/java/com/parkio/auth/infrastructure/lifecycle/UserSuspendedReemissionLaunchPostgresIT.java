package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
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
 * The one-shot re-emission as {@code main} starts it: a context with no web server, no Kafka listener and no
 * scheduler, one run, an exit code, and nothing new on a second run.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class UserSuspendedReemissionLaunchPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_reemission_launch_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateSchema() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void aDryRunThenARunSendEachSuspensionOnceAndExitWithoutServingAnything() {
        insert("SUSPENDED", Instant.parse("2026-11-01T08:00:00Z"));
        insert("SUSPENDED", null);
        insert("ACTIVE", null);

        UserSuspendedReemissionLaunch.Outcome dryRun = UserSuspendedReemissionLaunch.execute(database(true));
        assertThat(dryRun.code()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(dryRun.report().emitted()).isEqualTo(2);
        assertThat(suspendedInOutbox()).isZero();

        UserSuspendedReemissionLaunch.Outcome run = UserSuspendedReemissionLaunch.execute(database(false));
        assertThat(run.code()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(run.webServer()).isFalse();
        assertThat(run.listenerContainers()).isZero();
        assertThat(run.scheduling()).isFalse();
        assertThat(run.report().emitted()).isEqualTo(2);
        assertThat(suspendedInOutbox()).isEqualTo(2);

        UserSuspendedReemissionLaunch.Outcome again = UserSuspendedReemissionLaunch.execute(database(false));
        assertThat(again.code()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(again.report().emitted()).isZero();
        assertThat(again.report().alreadyEmitted()).isEqualTo(2);
        assertThat(suspendedInOutbox()).isEqualTo(2);
    }

    @Test
    void theProfileIsWhatSelectsTheCommand() {
        assertThat(UserSuspendedReemissionLaunch.applies(
                Map.of("SPRING_PROFILES_ACTIVE", "prod, suspension-reemission"), new java.util.Properties())).isTrue();
        assertThat(UserSuspendedReemissionLaunch.applies(
                Map.of("SPRING_PROFILES_ACTIVE", "prod"), new java.util.Properties())).isFalse();
        assertThat(UserSuspendedReemissionLaunch.applies(Map.of(), new java.util.Properties())).isFalse();
    }

    private static Map<String, Object> database(boolean dryRun) {
        return Map.of(
                "spring.datasource.url", POSTGRES.getJdbcUrl(),
                "spring.datasource.username", POSTGRES.getUsername(),
                "spring.datasource.password", POSTGRES.getPassword(),
                // The test resources configure H2; production has no driver override.
                "spring.datasource.driver-class-name", POSTGRES.getDriverClassName(),
                "spring.jpa.hibernate.ddl-auto", "validate",
                "parkio.auth.suspension-reemission.dry-run", String.valueOf(dryRun),
                "management.tracing.export.enabled", "false");
    }

    private static long suspendedInOutbox() {
        return jdbc.queryForObject("SELECT count(*) FROM outbox_events WHERE event_type = 'UserSuspended'", Long.class);
    }

    private static void insert(String status, Instant changedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status, status_changed_at) "
                        + "VALUES (?, ?, 'synthetic-hash', ?, ?)",
                id, "reemission-" + id + "@example.test", status,
                changedAt == null ? null : Timestamp.from(changedAt));
    }
}
