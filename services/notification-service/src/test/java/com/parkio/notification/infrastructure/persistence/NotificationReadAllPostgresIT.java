package com.parkio.notification.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Map;
import java.util.Queue;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.hibernate.cfg.AvailableSettings;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.hibernate.autoconfigure.HibernatePropertiesCustomizer;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * "Mark all read" on PostgreSQL, with the Flyway schema, through the HTTP API: with 120 unread notifications, more
 * than the 50 the list returns, it brings the unread count to zero, and another user's notifications stay as they
 * were. The UPDATE Hibernate sends finds the rows through {@code idx_notifications_user_status} (V19).
 */
@Tag("integration")
@SpringBootTest
@AutoConfigureMockMvc
@Testcontainers(disabledWithoutDocker = true)
class NotificationReadAllPostgresIT {

    private static final String INDEX = "idx_notifications_user_status";
    private static final String EARLIER_READ_AT = "2026-11-01 08:00:00+00";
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

    @Autowired private MockMvc mockMvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private PlatformTransactionManager transactionManager;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void readAllBringsTheCountToZeroPastTheFiftyTheListReturnsAndLeavesOtherUsersAlone() throws Exception {
        UUID caller = UUID.randomUUID();
        insertNotificationsOf(caller, "SENT", 100);
        insertNotificationsOf(caller, "PENDING", 15);
        insertNotificationsOf(caller, "FAILED", 5);
        insertNotificationsOf(caller, "READ", 10);
        UUID otherUser = UUID.randomUUID();
        insertNotificationsOf(otherUser, "SENT", 40);
        unreadCount(caller).andExpect(jsonPath("$.count").value(120));

        readAll(caller)
                .andExpect(status().isOk())
                .andExpect(content().json("{\"markedRead\":120}", JsonCompareMode.STRICT));

        unreadCount(caller).andExpect(content().json("{\"count\":0}", JsonCompareMode.STRICT));
        mockMvc.perform(get("/api/v1/notifications/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", caller.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(50))
                .andExpect(jsonPath("$[?(@.status != 'READ')]").isEmpty());
        // The 120 it marked are READ, with a read time and one more version; the 10 read before kept theirs.
        assertThat(rowsOf(caller)).isEqualTo(Map.of(
                "READ marked now, version 1", 120L,
                "READ before, version 0", 10L));
        // Another user's notifications are untouched.
        assertThat(rowsOf(otherUser)).isEqualTo(Map.of("SENT unread, version 0", 40L));
        unreadCount(otherUser).andExpect(jsonPath("$.count").value(40));

        // Idempotent: nothing is left to mark, and nothing changes.
        readAll(caller).andExpect(content().json("{\"markedRead\":0}", JsonCompareMode.STRICT));
        assertThat(rowsOf(caller)).isEqualTo(Map.of(
                "READ marked now, version 1", 120L,
                "READ before, version 0", 10L));
    }

    @Test
    void readAllFindsTheRowsThroughTheUserStatusIndex() throws Exception {
        // 40 000 notifications of 2 000 other users, and the caller's 60 unread.
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at, read_at)
                SELECT gen_random_uuid(),
                       ('00000000-0000-4000-8000-' || lpad((n % 2000)::text, 12, '0'))::uuid,
                       'SYSTEM', 'IN_APP', 'Parkio', 'Parkio',
                       CASE WHEN n % 5 = 0 THEN 'SENT' ELSE 'READ' END,
                       now() - n * interval '1 minute',
                       CASE WHEN n % 5 = 0 THEN NULL ELSE now() END
                FROM generate_series(1, 40000) AS n""");
        UUID caller = UUID.randomUUID();
        insertNotificationsOf(caller, "SENT", 60);
        jdbc.execute("VACUUM ANALYZE notifications");

        STATEMENTS.clear();
        readAll(caller).andExpect(jsonPath("$.markedRead").value(60));
        String update = STATEMENTS.stream()
                .filter(sql -> sql.startsWith("update notifications"))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no read-all UPDATE captured in " + STATEMENTS));
        // Its parameters are, in order, the read time and the user id; READ is a literal.
        assertThat(update.chars().filter(c -> c == '?').count()).isEqualTo(2);

        Map<String, String> plans = new TransactionTemplate(transactionManager).execute(status -> {
            jdbc.execute("PREPARE read_all_plan AS " + update.replaceFirst("\\?", "\\$1").replaceFirst("\\?", "\\$2"));
            try {
                String execute = "EXPLAIN EXECUTE read_all_plan('2026-12-01T10:00:00Z', '" + caller + "')";
                jdbc.execute("SET LOCAL plan_cache_mode = force_custom_plan");
                String custom = String.join("\n", jdbc.queryForList(execute, String.class));
                jdbc.execute("SET LOCAL plan_cache_mode = force_generic_plan");
                String generic = String.join("\n", jdbc.queryForList(execute, String.class));
                return Map.of("custom", custom, "generic", generic);
            } finally {
                jdbc.execute("DEALLOCATE read_all_plan");
            }
        });
        System.out.println("Read-all UPDATE as sent: " + update);
        plans.forEach((kind, plan) -> System.out.println("EXPLAIN, " + kind + " plan:\n" + plan));

        for (String plan : plans.values()) {
            assertThat(plan).contains(INDEX).doesNotContain("Seq Scan");
        }
    }

    private ResultActions readAll(UUID userId) throws Exception {
        return mockMvc.perform(patch("/api/v1/notifications/me/read-all")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", userId.toString()));
    }

    private ResultActions unreadCount(UUID userId) throws Exception {
        return mockMvc.perform(get("/api/v1/notifications/me/unread-count")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", userId.toString()));
    }

    /** The user's rows by what they are now, read straight from the table. */
    private Map<String, Long> rowsOf(UUID userId) {
        Map<String, Long> rows = new TreeMap<>();
        jdbc.query("""
                SELECT CASE
                         WHEN status <> 'READ' THEN status || ' unread'
                         WHEN read_at = CAST(? AS timestamptz) THEN 'READ before'
                         WHEN read_at > now() - interval '1 hour' THEN 'READ marked now'
                         ELSE 'READ at another time'
                       END || ', version ' || version AS kind,
                       COUNT(*) AS rows
                FROM notifications WHERE user_id = ? GROUP BY 1""",
                rs -> {
                    rows.put(rs.getString("kind"), rs.getLong("rows"));
                }, EARLIER_READ_AT, userId);
        return rows;
    }

    /** {@code count} notifications of the user in that status, a minute apart; READ ones were read earlier. */
    private void insertNotificationsOf(UUID userId, String status, int count) {
        jdbc.update("""
                INSERT INTO notifications (id, user_id, type, channel, title, body, status, created_at, read_at)
                SELECT gen_random_uuid(), CAST(? AS uuid), 'SYSTEM', 'IN_APP', 'Parkio', 'Parkio',
                       CAST(? AS varchar), now() - n * interval '1 minute',
                       CASE WHEN CAST(? AS varchar) = 'READ' THEN CAST(? AS timestamptz) END
                FROM generate_series(1, ?) AS n""", userId, status, status, EARLIER_READ_AT, count);
    }
}
