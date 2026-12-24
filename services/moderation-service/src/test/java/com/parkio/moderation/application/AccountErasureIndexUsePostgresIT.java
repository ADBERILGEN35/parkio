package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.event.UserErasureRequestedEvent;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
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

/** The deletion of an account on 20,000 synthetic cases reads its few rows by index, not whole tables. */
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

        // Four cases about their spots, reported and appealed; never decided anything, like nearly every account.
        assertThat(tablesReadInFullByTheDeletionOf("user8")).isEmpty();
        // The same, and decided every 500th case as staff.
        assertThat(tablesReadInFullByTheDeletionOf("user7")).isEmpty();
    }

    /**
     * Counted inside the deletion's own transaction, as the difference to its start: PostgreSQL hands the numbers of a
     * connection on at most once a second, so the view can still hold those of the statements before.
     */
    private List<String> tablesReadInFullByTheDeletionOf(String user) {
        UUID userId = jdbc.queryForObject("SELECT md5(?)::uuid", UUID.class, user);
        return new TransactionTemplate(transactionManager).execute(status -> {
            Map<String, Long> before = readsInFull();
            erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), userId, Instant.now()));
            assertThat(jdbc.queryForObject("SELECT count(*) FROM moderation_cases WHERE owner_user_id = ?",
                    Long.class, userId)).isZero();
            return readsInFull().entrySet().stream()
                    .filter(table -> table.getValue() > before.get(table.getKey()))
                    .map(Map.Entry::getKey).sorted().toList();
        });
    }

    private Map<String, Long> readsInFull() {
        return jdbc.queryForList("""
                SELECT relname AS name, seq_scan AS reads FROM pg_stat_xact_user_tables
                WHERE relname IN ('appeals', 'moderation_cases', 'moderation_decisions', 'user_reports',
                                  'user_violations')""").stream()
                .collect(Collectors.toMap(row -> (String) row.get("name"), row -> (Long) row.get("reads")));
    }

    /** Four moderators decide nearly everything, so most staff ids stand in thousands of rows. */
    private void fillTheTables() {
        jdbc.execute("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              assigned_moderator_id, resolution_action, owner_user_id,
                                              opened_at, updated_at, resolved_at)
                SELECT md5('case' || n)::uuid, 'PARKING_SPOT', md5('spot' || n)::uuid, 'ILLEGAL_OR_RISKY', 'HIGH',
                       CASE WHEN n % 50 = 0 THEN 'OPEN' ELSE 'RESOLVED' END, 1,
                       CASE WHEN n % 50 = 0 THEN NULL WHEN n % 500 = 1 THEN md5('user7')::uuid
                            ELSE md5('moderator' || n % 4)::uuid END,
                       CASE WHEN n % 50 = 0 THEN NULL ELSE 'REJECT' END, md5('user' || n % 5000)::uuid,
                       now() - n * interval '25 minutes', now() - n * interval '25 minutes',
                       CASE WHEN n % 50 = 0 THEN NULL ELSE now() - n * interval '25 minutes' END
                FROM generate_series(1, 20000) n""");
        jdbc.execute("""
                INSERT INTO moderation_decisions (id, case_id, moderator_id, action)
                SELECT gen_random_uuid(), id, assigned_moderator_id, 'REJECT' FROM moderation_cases
                WHERE status = 'RESOLVED'""");
        jdbc.execute("""
                INSERT INTO user_violations (id, user_id, case_id, reason, severity, action)
                SELECT gen_random_uuid(), owner_user_id, id, reason, severity, 'REJECT' FROM moderation_cases
                WHERE status = 'RESOLVED'""");
        jdbc.execute("""
                INSERT INTO appeals (id, appeal_user_id, case_id, status, resolver_moderator_id)
                SELECT gen_random_uuid(), owner_user_id, id, CASE WHEN n % 10 = 0 THEN 'OPEN' ELSE 'REJECTED' END,
                       CASE WHEN n % 10 = 0 THEN NULL WHEN n % 500 = 3 THEN md5('user7')::uuid
                            ELSE md5('moderator' || n % 4)::uuid END
                FROM (SELECT c.*, row_number() OVER (ORDER BY id) AS n FROM moderation_cases c) numbered
                WHERE n <= 8000""");
        jdbc.execute("""
                INSERT INTO user_reports (id, reporter_user_id, target_type, target_id, reason, case_id)
                SELECT gen_random_uuid(), md5('user' || (n + 1) % 5000)::uuid, 'PARKING_SPOT', md5('spot' || n)::uuid,
                       'ILLEGAL_OR_RISKY', md5('case' || n)::uuid
                FROM generate_series(1, 20000) n""");
        jdbc.execute("ANALYZE");
    }
}
