package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.event.UserSessionsRevokedEvent;
import com.parkio.notification.domain.DevicePlatform;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.output.MigrateResult;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * C23 (MAUTH-12) on PostgreSQL: V20 adds {@code device_tokens.session_id} and its index to a populated schema, and
 * an ended session deactivates the tokens registered from it through the real mapping, once per event.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class DeviceTokenSessionPostgresIT {

    private static final String INDEX = "idx_device_tokens_user_session";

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

    @Autowired private NotificationApplicationService service;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void anEndedSessionDeactivatesItsTokensOncePerEvent() {
        UUID user = UUID.randomUUID();
        UUID ended = UUID.randomUUID();
        UUID kept = UUID.randomUUID();
        register(user, "ExponentPushToken[pg-ended]", ended);
        register(user, "ExponentPushToken[pg-kept]", kept);
        register(user, "ExponentPushToken[pg-no-session]", null);
        UserSessionsRevokedEvent revoked =
                new UserSessionsRevokedEvent(UUID.randomUUID(), user, "ADMIN_ENDED_ONE", ended, Instant.now());

        service.handleUserSessionsRevoked(revoked);

        assertThat(activeBySession(user)).containsOnly(
                Map.entry("ExponentPushToken[pg-kept]", kept.toString()),
                Map.entry("ExponentPushToken[pg-no-session]", "none"));

        register(user, "ExponentPushToken[pg-ended]", ended);
        service.handleUserSessionsRevoked(revoked);
        assertThat(activeBySession(user)).containsKey("ExponentPushToken[pg-ended]");

        service.handleUserSessionsRevoked(
                new UserSessionsRevokedEvent(UUID.randomUUID(), user, "SIGN_OUT_EVERYWHERE", null, Instant.now()));
        assertThat(activeBySession(user)).isEmpty();
    }

    @Test
    void sessionMigrationAppliesToAPopulatedSchema() {
        DriverManagerDataSource populated = databaseAtV19("device_tokens_sessions_populated");
        JdbcTemplate populatedJdbc = new JdbcTemplate(populated);
        populatedJdbc.update("""
                INSERT INTO device_tokens (id, user_id, token, platform, active, created_at, updated_at, version)
                SELECT gen_random_uuid(), gen_random_uuid(), 'ExponentPushToken[bulk-' || n || ']', 'ANDROID',
                       n % 4 <> 0, now(), now(), 0
                FROM generate_series(1, 2000) AS n""");

        MigrateResult result = migrateTo20(populated);

        assertThat(result.success).isTrue();
        assertThat(result.migrationsExecuted).isEqualTo(1);
        assertThat(populatedJdbc.queryForObject(
                "SELECT COUNT(*) FROM device_tokens WHERE session_id IS NULL", Long.class)).isEqualTo(2000);
        assertThat(populatedJdbc.queryForObject("SELECT indexdef FROM pg_indexes WHERE indexname = ?",
                String.class, INDEX))
                .isEqualTo("CREATE INDEX " + INDEX + " ON public.device_tokens USING btree (user_id, session_id)");
    }

    @Test
    void anIndexOfThatNameDefinedOtherwiseStopsTheMigration() {
        DriverManagerDataSource database = databaseAtV19("device_tokens_sessions_other_index");
        new JdbcTemplate(database).execute("CREATE INDEX " + INDEX + " ON device_tokens (user_id)");

        assertThatThrownBy(() -> migrateTo20(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(INDEX + " is not a valid btree index on device_tokens (user_id, session_id)");
    }

    private void register(UUID user, String token, UUID session) {
        service.registerDeviceToken(new RegisterDeviceTokenCommand(user, token, DevicePlatform.ANDROID, session));
    }

    private Map<String, String> activeBySession(UUID user) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT token, session_id FROM device_tokens WHERE user_id = ? AND active", user);
        return rows.stream().collect(java.util.stream.Collectors.toMap(
                row -> (String) row.get("token"),
                row -> row.get("session_id") == null ? "none" : row.get("session_id").toString()));
    }

    /** A new database in the container, migrated to V19, the version before the column. */
    private DriverManagerDataSource databaseAtV19(String name) {
        jdbc.execute("CREATE DATABASE " + name);
        DriverManagerDataSource database = new DriverManagerDataSource(
                "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + name,
                POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(database).locations("classpath:db/migration").target("19").load().migrate();
        return database;
    }

    /** V20 only, so the assertions stay true when later migrations arrive. */
    private static MigrateResult migrateTo20(DriverManagerDataSource database) {
        return Flyway.configure().dataSource(database).locations("classpath:db/migration").target("20").load()
                .migrate();
    }
}
