package com.parkio.parking.infrastructure.persistence.trust;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.persistence.jpa.TrustLedgerJpaRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.hibernate.resource.jdbc.spi.StatementInspector;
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

/**
 * N4 (review of #1001): each trust update under trust-policy-v2 asks for the latest evaluation of the running
 * version and for the rows of one spot. Both read only those rows through an index (V52), instead of every row
 * of the subject through V23's (subject_type, subject_id, trust_domain, evaluated_at, id) with a filter on the
 * version and the spot. The plans are of the SQL Hibernate sends for the repository methods the adapter calls.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class TrustLedgerQueryPlanPostgresIT {

    private static final String REPORTER = "REPORTER";
    private static final String DOMAIN = "PARKING_REPORT_ACCURACY";
    private static final String V1 = "trust-policy-v1";
    private static final String V2 = "trust-policy-v2";
    private static final String VERSION_INDEX = "idx_trust_ledger_subject_domain_version_evaluated";
    private static final String GROUP_INDEX = "idx_trust_ledger_subject_domain_version_group";

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_trust_ledger_plan_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.jpa.properties.hibernate.session_factory.statement_inspector",
                RecordingStatementInspector.class::getName);
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.outcome-validation.enabled", () -> "false");
        registry.add("parkio.lifecycle.trust-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private TrustLedgerJpaRepository ledger;

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void theV2UpdateReadsOnlyTheRunningVersionAndTheSpotThroughAnIndex() {
        UUID subject = UUID.randomUUID();
        UUID outcome = outcome();
        // A reporter with a long v1 history and a few v2 rows, next to many other reporters: the shape after
        // switching to v2, when every update of this reporter asks for its v2 rows only.
        rows("md5('other' || (n % 400))::uuid", V1, "md5('other-group' || (n % 4000))::uuid", outcome, 20_000);
        rows("'" + subject + "'::uuid", V1, "md5('v1-group' || (n % 400))::uuid", outcome, 2_000);
        rows("'" + subject + "'::uuid", V2, "md5('v2-group' || (n % 10))::uuid", outcome, 40);
        UUID group = jdbc.queryForObject("SELECT md5('v2-group' || 3)::uuid", UUID.class);
        jdbc.execute("ANALYZE trust_ledger");

        String latest = plan(sqlOf(() -> ledger.findLatestEvaluatedAt(REPORTER, subject, DOMAIN, V2)),
                REPORTER, subject, DOMAIN, V2);
        String ofSpot = plan(sqlOf(() -> ledger
                        .findBySubjectTypeAndSubjectIdAndTrustDomainAndTrustPolicyVersionAndSourceEvidenceGroupIdOrderByEvaluatedAtAscIdAsc(
                                REPORTER, subject, DOMAIN, V2, group)),
                REPORTER, subject, DOMAIN, V2, group);
        String ofVersion = plan(sqlOf(() -> ledger
                        .findBySubjectTypeAndSubjectIdAndTrustDomainAndTrustPolicyVersionOrderByEvaluatedAtAscIdAsc(
                                REPORTER, subject, DOMAIN, V2)),
                REPORTER, subject, DOMAIN, V2);

        assertThat(latest).contains(VERSION_INDEX).contains("trust_policy_version").doesNotContain("Filter:");
        assertThat(ofSpot).contains(GROUP_INDEX).contains("source_evidence_group_id")
                .doesNotContain("Filter:").doesNotContain("Sort");
        assertThat(ofVersion).contains(VERSION_INDEX).contains("trust_policy_version")
                .doesNotContain("Filter:").doesNotContain("Sort");
    }

    private UUID outcome() {
        UUID spot = UUID.randomUUID();
        UUID outcome = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'CAR', 'STREET', 'LEGAL', 'ACTIVE', now() + interval '1 day')
                """, spot, UUID.randomUUID(), UUID.randomUUID());
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                VALUES (?, ?, ?, 'v1', 'v1', 'VERIFICATION', ?, now(), now(), 'CONFIRMED_CORRECT', 90,
                    'COMMUNITY_CLAIM_CONFIRMED', false, '{}')
                """, outcome, UUID.randomUUID(), spot, UUID.randomUUID());
        return outcome;
    }

    /** {@code count} ledger rows of one version, one a second apart; subject and group are SQL over {@code n}. */
    private void rows(String subject, String version, String group, UUID outcome, int count) {
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'REPORTER', %s, 'PARKING_REPORT_ACCURACY', ?,
                    'trust-snapshot-v1', 'trust-attribution-v1', ?, gen_random_uuid(), %s, 'VALIDATED_OUTCOME_REPORTER',
                    'REPORTER', 'DIRECT', 'ELIGIBLE', 'POSITIVE', 'DEVELOPING', now() - make_interval(secs => n),
                    '{}', '{}', '{}'
                FROM generate_series(1, ?) AS n
                """.formatted(subject, group), version, outcome, count);
    }

    /** The one statement on trust_ledger that Hibernate sends for the call. */
    private static String sqlOf(Runnable call) {
        RecordingStatementInspector.STATEMENTS.clear();
        call.run();
        List<String> statements = RecordingStatementInspector.STATEMENTS.stream()
                .filter(sql -> sql.contains("trust_ledger"))
                .toList();
        assertThat(statements).hasSize(1);
        return statements.get(0);
    }

    /** EXPLAIN of the statement with its parameters, in order, as literals. */
    private String plan(String sql, Object... parameters) {
        List<String> parts = new ArrayList<>(List.of(sql.split("\\?", -1)));
        assertThat(parts).hasSize(parameters.length + 1);
        StringBuilder bound = new StringBuilder(parts.get(0));
        for (int i = 0; i < parameters.length; i++) {
            bound.append('\'').append(parameters[i]).append('\'').append(parts.get(i + 1));
        }
        String plan = String.join("\n", jdbc.queryForList("EXPLAIN " + bound, String.class));
        System.out.println("Plan of " + bound + "\n" + plan);
        return plan;
    }

    /** Hibernate creates it by name from the session factory setting above. */
    public static class RecordingStatementInspector implements StatementInspector {

        static final List<String> STATEMENTS = new CopyOnWriteArrayList<>();

        @Override
        public String inspect(String sql) {
            STATEMENTS.add(sql);
            return sql;
        }
    }
}
