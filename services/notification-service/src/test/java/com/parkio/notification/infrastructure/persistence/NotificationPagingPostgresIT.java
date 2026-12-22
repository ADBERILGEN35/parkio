package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.notification.application.NotificationCursor;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.hibernate.cfg.AvailableSettings;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The notification list's pages on PostgreSQL, whose timestamps have microseconds and whose order of ids is not
 * Java's: they meet without a gap or a repeat also inside a run of equal timestamps, and an older page of a user with
 * a small share of the table starts at its position in {@code idx_notifications_user} (V1), so it needs no index of
 * its own.
 */
@Tag("integration")
@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
class NotificationPagingPostgresIT {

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
    void pagesMeetInsideARunOfEqualTimestamps() {
        UUID user = UUID.randomUUID();
        Instant newest = Instant.parse("2026-11-30T09:00:00.123456Z");
        // Nine at each of seven instants one microsecond apart, in pages of five.
        for (int instant = 0; instant < 7; instant++) {
            insert(user, newest.minusNanos(1_000L * instant), 9);
        }
        insert(UUID.randomUUID(), newest, 9);

        List<UUID> walked = new ArrayList<>();
        List<Notification> page = notifications.findRecentByUserId(user, 5);
        while (!page.isEmpty()) {
            page.forEach(notification -> walked.add(notification.id()));
            Notification last = page.get(page.size() - 1);
            page = notifications.findByUserIdBefore(user, new NotificationCursor(last.createdAt(), last.id()), 5);
        }

        assertThat(walked).isEqualTo(jdbc.queryForList(
                "SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC", UUID.class, user));
        assertThat(walked).hasSize(63).doesNotHaveDuplicates();
    }

    @Test
    void anOlderPageStartsAtItsPositionInTheUsersIndex() {
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at)
                SELECT gen_random_uuid(), ('00000000-0000-4000-8000-' || lpad((n % 200)::text, 12, '0'))::uuid,
                       'SYSTEM', 'IN_APP', 'Parkio', 'Parkio', 'SENT', now() - n * interval '1 minute'
                FROM generate_series(1, 40000) AS n""");
        jdbc.execute("ANALYZE notifications");
        UUID user = UUID.fromString("00000000-0000-4000-8000-000000000007");
        // Half of the user's 200 are older. With many more (1 in 20 rows) the planner prefers idx_notifications_created_at.
        Instant position = Instant.now().minusSeconds(60L * 20_000);

        STATEMENTS.clear();
        assertThat(notifications.findByUserIdBefore(user, new NotificationCursor(position, UUID.randomUUID()), 51))
                .hasSize(51);
        String page = STATEMENTS.stream()
                .filter(sql -> sql.contains("from notifications"))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no page query captured in " + STATEMENTS));
        // As sent: the user, the time twice, the id, the page size.
        assertThat(page.chars().filter(c -> c == '?').count()).isEqualTo(5);
        String numbered = page;
        for (int parameter = 1; parameter <= 5; parameter++) {
            numbered = numbered.replaceFirst("\\?", "\\$" + parameter);
        }
        String prepared = numbered;

        String plan = new TransactionTemplate(transactionManager).execute(status -> {
            jdbc.execute("PREPARE older_page AS " + prepared);
            try {
                jdbc.execute("SET LOCAL plan_cache_mode = force_custom_plan");
                return String.join("\n", jdbc.queryForList(
                        "EXPLAIN (ANALYZE, TIMING OFF, SUMMARY OFF) EXECUTE older_page('" + user + "', '" + position
                                + "', '" + position + "', '" + UUID.randomUUID() + "', 51)", String.class));
            } finally {
                jdbc.execute("DEALLOCATE older_page");
            }
        });
        System.out.println("Older page as sent: " + page + "\nEXPLAIN ANALYZE:\n" + plan);

        assertThat(plan).containsPattern("\\bidx_notifications_user\\b").doesNotContain("Seq Scan");
        assertThat(plan.lines().filter(line -> line.contains("Index Cond:")).findFirst()).hasValueSatisfying(
                condition -> assertThat(condition).contains("user_id = ", "created_at <= "));
    }

    private void insert(UUID userId, Instant createdAt, int count) {
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at)
                SELECT gen_random_uuid(), CAST(? AS uuid), 'SYSTEM', 'IN_APP', 'Parkio', 'Parkio', 'SENT', ?
                FROM generate_series(1, ?)""", userId, Timestamp.from(createdAt), count);
    }
}
