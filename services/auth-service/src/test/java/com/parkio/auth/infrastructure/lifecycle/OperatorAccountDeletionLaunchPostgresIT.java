package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.infrastructure.lifecycle.OperatorAccountDeletionCommand.Outcome;
import com.parkio.auth.infrastructure.lifecycle.OperatorAccountDeletionCommand.Report;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The one-shot account deletion as {@code main} starts it: its own small context (one with a web server, a Kafka
 * listener or a scheduler is refused), one run, an exit code.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class OperatorAccountDeletionLaunchPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_operator_deletion_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @Container
    static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7-alpine"))
            .withExposedPorts(6379);

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateSchema() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void aDryRunThenARunThenASecondRun() {
        UUID account = suspendedAccount();

        assertThat(OperatorAccountDeletionLaunch.execute(settings(account.toString(), Map.of())))
                .as("a dry run unless told otherwise")
                .isEqualTo(new Report(Outcome.WOULD_START, null, "NONE", null));
        assertThat(eventsFor(account)).isZero();

        Report run = OperatorAccountDeletionLaunch.execute(settings(account.toString(), execute()));
        assertThat(run.outcome()).isEqualTo(Outcome.STARTED);
        assertThat(run.exitCode()).isEqualTo(OperatorAccountDeletionLaunch.EXIT_DONE);
        assertThat(eventsFor(account)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT status FROM auth_users WHERE id = ?", String.class, account))
                .isEqualTo("ERASURE_IN_PROGRESS");

        assertThat(OperatorAccountDeletionLaunch.execute(settings(account.toString(), execute())))
                .isEqualTo(new Report(Outcome.ALREADY_REQUESTED, run.requestId(), "IN_PROGRESS", null));
        assertThat(eventsFor(account)).isEqualTo(1);
    }

    /** The login throttle's entries go with the account, as after the owner's own request. */
    @Test
    void aRunForgetsWhatTheLoginThrottleKeepsOfTheAccount() {
        LettuceConnectionFactory connections =
                new LettuceConnectionFactory(REDIS.getHost(), REDIS.getMappedPort(6379));
        connections.afterPropertiesSet();
        try {
            StringRedisTemplate redis = new StringRedisTemplate(connections);
            UUID account = suspendedAccount();
            var tracker = new com.parkio.auth.application.ThrottledLoginFailureTracker(
                    new com.parkio.auth.infrastructure.security.RedisLoginThrottleStore(redis),
                    com.parkio.auth.application.LoginThrottleKeys.of(THROTTLE_KEY, null));
            tracker.recordFailure(emailOf(account), "198.51.100.7", java.time.Instant.now());
            assertThat(redis.keys("auth:login:v3:*")).isNotEmpty();

            OperatorAccountDeletionLaunch.execute(settings(account.toString(), execute()));

            assertThat(redis.keys("auth:login:v3:*")).isEmpty();
        } finally {
            connections.destroy();
        }
    }

    /** The command has no evidence store: the running service's worker records the request. */
    @Test
    void withDurableRecordingOnTheRequestIsLeftToTheRunningServicesWorker() {
        UUID account = suspendedAccount();
        Map<String, Object> durable = execute();
        durable.put("parkio.privacy.account-erasure.durable-recording-enabled", "true");

        Report run = OperatorAccountDeletionLaunch.execute(settings(account.toString(), durable));

        assertThat(run.outcome()).isEqualTo(Outcome.STARTED);
        assertThat(jdbc.queryForObject("SELECT durable_recording_status FROM erasure_requests WHERE id = ?",
                String.class, run.requestId())).isEqualTo("PENDING_DURABLE");
    }

    @Test
    void whileTheDeletionSwitchIsOffItRefusesAndChangesNothing() {
        UUID account = suspendedAccount();
        Map<String, Object> off = execute();
        off.put("parkio.privacy.account-erasure.enabled", "false");

        Report refused = OperatorAccountDeletionLaunch.execute(settings(account.toString(), off));
        assertThat(refused).isEqualTo(new Report(Outcome.REFUSED, null, null, "ACCOUNT_ERASURE_DISABLED"));
        assertThat(refused.exitCode()).isEqualTo(OperatorAccountDeletionLaunch.EXIT_REFUSED);

        off.put("parkio.auth.account-deletion.dry-run", "true");
        assertThat(OperatorAccountDeletionLaunch.execute(settings(account.toString(), off))).isEqualTo(refused);

        assertThat(eventsFor(account)).isZero();
        assertThat(jdbc.queryForObject("SELECT status FROM auth_users WHERE id = ?", String.class, account))
                .isEqualTo("SUSPENDED");
    }

    @Test
    void withoutAnAccountIdOrWithoutItsAddressItRefuses() {
        UUID account = suspendedAccount();

        assertThat(OperatorAccountDeletionLaunch.execute(settings("", execute())))
                .isEqualTo(new Report(Outcome.REFUSED, null, null, "ACCOUNT_ID_INVALID"));

        Map<String, Object> noAddress = execute();
        noAddress.put("parkio.auth.account-deletion.email", " ");
        assertThat(OperatorAccountDeletionLaunch.execute(settings(account.toString(), noAddress)))
                .isEqualTo(new Report(Outcome.REFUSED, null, null, "ACCOUNT_EMAIL_MISSING"));
        assertThat(eventsFor(account)).isZero();
    }

    @Test
    void theProfileIsWhatSelectsTheCommand() {
        assertThat(OperatorAccountDeletionLaunch.applies(
                Map.of("SPRING_PROFILES_ACTIVE", "prod, account-deletion"), new Properties())).isTrue();
        assertThat(OperatorAccountDeletionLaunch.applies(
                Map.of("SPRING_PROFILES_ACTIVE", "prod"), new Properties())).isFalse();
        assertThat(OperatorAccountDeletionLaunch.applies(Map.of(), new Properties())).isFalse();
    }

    private static final String THROTTLE_KEY = "test-test-test-test-test-test-test-test";

    private static Map<String, Object> execute() {
        return new HashMap<>(Map.of("parkio.auth.account-deletion.dry-run", "false"));
    }

    private static Map<String, Object> settings(String accountId, Map<String, Object> more) {
        Map<String, Object> settings = new HashMap<>(Map.of(
                "spring.datasource.url", POSTGRES.getJdbcUrl(),
                "spring.datasource.username", POSTGRES.getUsername(),
                "spring.datasource.password", POSTGRES.getPassword(),
                // The test resources configure H2; production has no driver override.
                "spring.datasource.driver-class-name", POSTGRES.getDriverClassName(),
                "spring.jpa.hibernate.ddl-auto", "validate",
                "management.tracing.export.enabled", "false"));
        settings.put("spring.data.redis.host", REDIS.getHost());
        settings.put("spring.data.redis.port", REDIS.getMappedPort(6379));
        settings.put("parkio.security.login-throttle.hmac-key", THROTTLE_KEY);
        settings.put("parkio.privacy.account-erasure.enabled", "true");
        settings.put("parkio.auth.account-deletion.account-id", accountId);
        settings.put("parkio.auth.account-deletion.email", "operator-deletion-" + accountId + "@example.test");
        settings.putAll(more);
        return settings;
    }

    private static UUID suspendedAccount() {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status) VALUES (?, ?, 'synthetic-hash', "
                + "'SUSPENDED')", id, emailOf(id));
        return id;
    }

    private static String emailOf(UUID id) {
        return "operator-deletion-" + id + "@example.test";
    }

    private static long eventsFor(UUID account) {
        return jdbc.queryForObject("SELECT count(*) FROM outbox_events WHERE event_type = 'UserErasureRequested' "
                + "AND payload LIKE ?", Long.class, "%" + account + "%");
    }
}
