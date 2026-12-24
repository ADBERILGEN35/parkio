package com.parkio.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.event.UserErasureRequestedEvent;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The deletion of an account among 20,000 synthetic notifications reads its few rows by index, not whole tables. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class AccountErasureIndexUsePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
    }

    @Autowired private JdbcTemplate jdbc;
    @Autowired private AccountErasureHandler erasure;
    @Autowired private PlatformTransactionManager transactionManager;

    @Test
    void theDeletionReadsNoTableInFull() {
        fillTheTables();
        UUID userId = jdbc.queryForObject("SELECT md5('user7')::uuid", UUID.class);
        assertThat(countOf("device_tokens", userId)).isEqualTo(2);
        assertThat(countOf("notification_delivery_attempts", userId)).isEqualTo(4);

        // Counted inside the deletion's own transaction, where the statistics view shows only what it did. The
        // check of a deleted token's attempts runs in it too, for each token.
        List<String> readInFull = new TransactionTemplate(transactionManager).execute(status -> {
            erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), userId, Instant.now()));
            return jdbc.queryForList("""
                    SELECT relname FROM pg_stat_xact_user_tables
                    WHERE seq_scan > 0
                      AND relname IN ('device_tokens', 'held_decision_facts', 'notification_delivery_attempts',
                                      'notification_preferences', 'notifications')
                    ORDER BY relname""", String.class);
        });

        assertThat(readInFull).isEmpty();
        assertThat(countOf("device_tokens", userId)).isZero();
        assertThat(countOf("notification_delivery_attempts", userId)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM notification_delivery_attempts", Long.class))
                .isEqualTo(19_996);
    }

    private long countOf(String table, UUID userId) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE user_id = ?", Long.class, userId);
    }

    private void fillTheTables() {
        jdbc.execute("""
                INSERT INTO device_tokens (id, user_id, token, platform)
                SELECT md5('token' || n)::uuid, md5('user' || n % 5000)::uuid, 'synthetic-device-' || n, 'ANDROID'
                FROM generate_series(1, 10000) n""");
        jdbc.execute("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at)
                SELECT md5('notification' || n)::uuid, md5('user' || n % 5000)::uuid, 'SYSTEM', 'IN_APP', 'Synthetic',
                       'Synthetic', 'SENT', now() - n * interval '1 minute'
                FROM generate_series(1, 20000) n""");
        jdbc.execute("""
                INSERT INTO notification_delivery_attempts (id, notification_id, user_id, channel, device_token_id,
                                                            status, attempt_count, created_at)
                SELECT gen_random_uuid(), md5('notification' || n)::uuid, md5('user' || n % 5000)::uuid, 'PUSH',
                       md5('token' || (1 + (n - 1) % 10000))::uuid, 'SENT', 1, now() - n * interval '1 minute'
                FROM generate_series(1, 20000) n""");
        jdbc.execute("""
                INSERT INTO notification_preferences (user_id)
                SELECT md5('user' || n)::uuid FROM generate_series(1, 5000) n""");
        jdbc.execute("""
                INSERT INTO held_decision_facts (id, decision_id, user_id, facts, held_at)
                SELECT gen_random_uuid(), gen_random_uuid(), md5('user' || n)::uuid, '{}', now()
                FROM generate_series(1, 5000) n""");
        jdbc.execute("ANALYZE");
    }
}
