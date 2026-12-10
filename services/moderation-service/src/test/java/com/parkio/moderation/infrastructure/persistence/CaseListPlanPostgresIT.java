package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.infrastructure.persistence.jpa.ModerationCaseJpaRepository;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The staff case list without a status ({@code GET /cases}, waiting cases first) on 20,000 synthetic cases: a
 * page is read in the list's order from {@code idx_moderation_cases_staff_order}, not by reading and sorting
 * the whole table, and the order is the one staff see.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class CaseListPlanPostgresIT {

    private static final Set<ModerationStatus> WAITING = Set.of(ModerationStatus.OPEN, ModerationStatus.IN_REVIEW);

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_case_list_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ModerationCaseRepository cases;

    private static boolean seeded;

    /**
     * About a year of cases, one every 25 minutes: one in twenty still OPEN, one in a hundred IN_REVIEW, the
     * rest closed; the oldest case of all is still OPEN. Seeded once for the class's tests, which only read.
     */
    @BeforeEach
    void seedOnce() {
        if (seeded) {
            return;
        }
        seeded = true;
        jdbc.execute("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              opened_at, updated_at)
                SELECT CAST(md5('case' || g) AS uuid), 'PARKING_SPOT', CAST(md5('spot' || g) AS uuid),
                       'ILLEGAL_OR_RISKY', 'HIGH',
                       CASE WHEN g = 1 OR g % 20 = 0 THEN 'OPEN' WHEN g % 100 = 7 THEN 'IN_REVIEW'
                            WHEN g % 3 = 0 THEN 'EXPIRED' ELSE 'RESOLVED' END,
                       1,
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '25 minutes',
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '25 minutes'
                FROM generate_series(1, 20000) g
                """);
        jdbc.execute("ANALYZE moderation_cases");
    }

    @Test
    void aPageOfTheStaffListIsReadInOrderFromTheIndex() {
        for (int offset : new int[] {0, 1000}) {
            String plan = String.join("\n", jdbc.queryForList("EXPLAIN " + ModerationCaseJpaRepository.ACTIVE_FIRST_SQL
                    + " OFFSET " + offset + " ROWS FETCH FIRST 200 ROWS ONLY", String.class));

            assertThat(plan).as("offset %d:%n%s", offset, plan)
                    .contains("idx_moderation_cases_staff_order")
                    .doesNotContain("Sort")
                    .doesNotContain("Seq Scan");
        }
    }

    @Test
    void waitingCasesComeFirstNewestFirstThenEveryOtherCaseNewestFirst() {
        List<ModerationCase> listed = cases.findRecent(0, 1500);

        long waiting = jdbc.queryForObject(
                "SELECT count(*) FROM moderation_cases WHERE status IN ('OPEN', 'IN_REVIEW')", Long.class);
        assertThat(listed).hasSize(1500);
        assertThat(listed.subList(0, (int) waiting)).allMatch(c -> WAITING.contains(c.status()));
        assertThat(listed.subList((int) waiting, listed.size())).noneMatch(c -> WAITING.contains(c.status()));
        assertThat(listed.subList(0, (int) waiting))
                .isSortedAccordingTo(Comparator.comparing(ModerationCase::openedAt).reversed());
        assertThat(listed.subList((int) waiting, listed.size()))
                .isSortedAccordingTo(Comparator.comparing(ModerationCase::openedAt).reversed());
        // The oldest case of all still waits, so it closes the waiting group.
        assertThat(listed.get((int) waiting - 1).openedAt()).isEqualTo(
                jdbc.queryForObject("SELECT min(opened_at) FROM moderation_cases", java.sql.Timestamp.class)
                        .toInstant());
    }
}
