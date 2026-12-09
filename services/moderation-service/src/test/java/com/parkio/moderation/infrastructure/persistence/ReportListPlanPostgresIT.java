package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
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
 * Measures the staff report list ({@code GET /reports}) on 300,000 synthetic reports: the plan
 * must read the newest reports through the {@code created_at} indexes and stop at the page, not
 * read and sort the table. Off by default (it seeds a large table); run it with
 * {@code PARKIO_REPORT_LIST_PLAN=true ./gradlew :services:moderation-service:integrationTest
 * --tests '*ReportListPlanPostgresIT' --rerun}. The plans are written to
 * {@code build/report-list-plans.txt}.
 */
@Tag("integration")
@EnabledIfEnvironmentVariable(named = "PARKIO_REPORT_LIST_PLAN", matches = "true")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ReportListPlanPostgresIT {

    private static final int REPORTS = 300_000;

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_report_plan_it")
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
        registry.add("parkio.gateway.internal-secret",
                () -> "test-only-parkio-gateway-internal-secret-0123456789");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void theReportListReadsOnlyThePageItShows() throws IOException {
        seed();
        UUID viewer = UUID.fromString(jdbc.queryForObject("SELECT CAST(md5('owner7') AS uuid)", String.class));

        StringBuilder out = new StringBuilder();
        List<String> plans = new ArrayList<>();
        for (boolean withoutCase : new boolean[] {false, true}) {
            for (int page : new int[] {0, 50, 1000}) {
                String plan = explain(withoutCase, viewer, page, 200);
                plans.add(plan);
                out.append("== withoutCase=").append(withoutCase).append(" page=").append(page)
                        .append(" size=200 (staff viewer, not super admin)\n").append(plan).append("\n\n");
            }
        }
        // GET /cases/{caseId}/reports: what Spring Data derives from findByCaseIdOrderByCreatedAtDescIdAsc.
        String casePlan = String.join("\n", jdbc.queryForList("""
                EXPLAIN (ANALYZE, BUFFERS)
                SELECT * FROM user_reports WHERE case_id = CAST(md5('case2') AS uuid)
                ORDER BY created_at DESC, id ASC OFFSET 0 ROWS FETCH FIRST 200 ROWS ONLY
                """, String.class));
        plans.add(casePlan);
        out.append("== case reports, page 0 size=200\n").append(casePlan).append("\n\n");
        Path file = Path.of("build", "report-list-plans.txt");
        Files.createDirectories(file.getParent());
        Files.writeString(file, out.toString(), StandardCharsets.UTF_8);
        System.out.println(out);

        assertThat(plans).allSatisfy(plan -> assertThat(plan).doesNotContain("Seq Scan on user_reports"));
    }

    private String explain(boolean withoutCase, UUID viewer, int page, int size) {
        String sql = "EXPLAIN (ANALYZE, BUFFERS) " + UserReportRepositoryAdapter.recentReportsSql(withoutCase, true);
        List<String> lines = jdbc.queryForList(sql, String.class, viewer, viewer, viewer, viewer, size,
                (long) page * size);
        return String.join("\n", lines);
    }

    /**
     * About a year of reports, one every 100 s: three in five about a spot, one in four about a
     * photo, the rest about an account; four in five spot reports fed one of 30,000 cases. 100,000
     * spots with owners from 5,000 accounts, 50,000 photos linked to spots.
     */
    private void seed() {
        jdbc.execute("""
                INSERT INTO moderation_cases (id, target_type, target_id, reason, severity, status, report_count,
                                              opened_at, updated_at)
                SELECT CAST(md5('case' || g) AS uuid), 'PARKING_SPOT', CAST(md5('spot' || g) AS uuid),
                       'ILLEGAL_OR_RISKY', 'HIGH', CASE WHEN g % 10 = 0 THEN 'OPEN' ELSE 'RESOLVED' END, 1,
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '15 minutes',
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '15 minutes'
                FROM generate_series(1, 30000) g
                """);
        jdbc.execute("""
                INSERT INTO spot_owners (parking_spot_id, owner_user_id, created_at)
                SELECT CAST(md5('spot' || g) AS uuid), CAST(md5('owner' || (g % 5000)) AS uuid),
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '5 minutes'
                FROM generate_series(1, 100000) g
                """);
        jdbc.execute("""
                INSERT INTO media_spot_links (media_id, parking_spot_id, linked_at)
                SELECT CAST(md5('media' || g) AS uuid), CAST(md5('spot' || g) AS uuid),
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '5 minutes'
                FROM generate_series(1, 50000) g
                """);
        jdbc.execute("""
                INSERT INTO user_reports (id, reporter_user_id, target_type, target_id, reason, description, case_id,
                                          created_at)
                SELECT CAST(md5('report' || g) AS uuid), CAST(md5('reporter' || g) AS uuid),
                       CASE WHEN g % 20 < 12 THEN 'PARKING_SPOT' WHEN g % 20 < 17 THEN 'MEDIA' ELSE 'USER' END,
                       CASE WHEN g % 20 < 12 THEN CAST(md5('spot' || (g % 30000 + 1)) AS uuid)
                            WHEN g % 20 < 17 THEN CAST(md5('media' || (g % 50000 + 1)) AS uuid)
                            ELSE CAST(md5('owner' || (g % 5000)) AS uuid) END,
                       CASE WHEN g % 20 < 12 AND g % 5 <> 0 THEN 'ILLEGAL_OR_RISKY' ELSE 'WRONG_LOCATION' END,
                       'synthetic report ' || g,
                       CASE WHEN g % 20 < 12 AND g % 5 <> 0 THEN CAST(md5('case' || (g % 30000 + 1)) AS uuid) END,
                       TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * INTERVAL '100 seconds'
                FROM generate_series(1, """ + REPORTS + ") g");
        jdbc.execute("ANALYZE");
    }
}
