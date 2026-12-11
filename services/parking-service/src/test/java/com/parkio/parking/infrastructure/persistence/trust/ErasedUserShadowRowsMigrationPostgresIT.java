package com.parkio.parking.infrastructure.persistence.trust;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.ParkingMigrations;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * D-C1 (PKTRUST-12): V50 deletes the shadow rows that erasures before it moved to the shared
 * erased-user id, with their calibration copies, and nothing of anyone else.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ErasedUserShadowRowsMigrationPostgresIT {

    private static final UUID SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_erased_shadow_migration_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Test
    void sharedErasedUserRowsAndTheirCalibrationCopiesAreDeletedAndOthersKept() throws Exception {
        Flyway before = flyway(MigrationVersion.fromVersion("49"));
        before.clean();
        before.migrate();
        UUID user = UUID.randomUUID();
        try (Connection connection = openConnection()) {
            seed(connection, SENTINEL);
            seed(connection, SENTINEL);
            seed(connection, user);
            assertThat(rows(connection, SENTINEL)).containsOnly(Map.entry("trust_snapshot", 1L),
                    Map.entry("trust_ledger", 2L), Map.entry("fraud_evaluation_ledger", 2L),
                    Map.entry("pending_reward_ledger", 2L), Map.entry("calibration_observation", 4L));
        }

        flyway(null).migrate();

        try (Connection connection = openConnection()) {
            assertThat(currentVersion(connection)).isEqualTo(ParkingMigrations.latestVersion());
            assertThat(rows(connection, SENTINEL).values()).containsOnly(0L);
            assertThat(rows(connection, user)).containsOnly(Map.entry("trust_snapshot", 1L),
                    Map.entry("trust_ledger", 1L), Map.entry("fraud_evaluation_ledger", 1L),
                    Map.entry("pending_reward_ledger", 1L), Map.entry("calibration_observation", 2L));
            assertThat(count(connection, "SELECT count(*) FROM calibration_observation")).isEqualTo(2L);
            // The spots and outcomes of the shared id stay: the anonymised data the shadow rows came from.
            assertThat(count(connection, "SELECT count(*) FROM parking_spots WHERE owner_user_id = '" + SENTINEL + "'"))
                    .isEqualTo(2L);
        }

        // Idempotent: run again on purpose, as a repair would.
        try (Connection connection = openConnection(); var again = connection.createStatement()) {
            again.execute(new String(getClass().getResourceAsStream(
                    "/db/migration/V50__delete_shadow_rows_of_erased_users.sql").readAllBytes(),
                    java.nio.charset.StandardCharsets.UTF_8));
            assertThat(rows(connection, SENTINEL).values()).containsOnly(0L);
            assertThat(rows(connection, user).values()).containsOnly(1L, 2L);
        }
    }

    /** One spot and outcome of the subject, a row in each shadow table, and two calibration copies. */
    private static void seed(Connection connection, UUID subject) throws SQLException {
        UUID spot = UUID.randomUUID();
        UUID outcome = UUID.randomUUID();
        UUID trustEvaluation = UUID.randomUUID();
        UUID fraudEvaluation = UUID.randomUUID();
        update(connection, """
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'CAR', 'STREET', 'LEGAL', 'ACTIVE', now() + interval '1 day')
                """, spot, subject, UUID.randomUUID());
        update(connection, """
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                VALUES (?, ?, ?, 'v1', 'v1', 'VERIFICATION', ?, now(), now(), 'CONFIRMED_CORRECT', 90,
                    'COMMUNITY_CLAIM_CONFIRMED', false, '{}')
                """, outcome, UUID.randomUUID(), spot, UUID.randomUUID());
        update(connection, """
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                VALUES (?, ?, 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1', 'trust-snapshot-v1',
                    'trust-attribution-v1', ?, ?, ?, 'VALIDATED_OUTCOME_REPORTER', 'REPORTER', 'DIRECT', 'ELIGIBLE',
                    'POSITIVE', 'DEVELOPING', now(), '{}', '{}', '{}')
                """, UUID.randomUUID(), trustEvaluation, subject, outcome, UUID.randomUUID(), outcome);
        update(connection, """
                INSERT INTO trust_snapshot (id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, last_evaluated_at, snapshot_json)
                VALUES (?, 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1', 'trust-snapshot-v1', now(), '{}')
                ON CONFLICT DO NOTHING
                """, UUID.randomUUID(), subject);
        update(connection, """
                INSERT INTO fraud_evaluation_ledger (id, evaluation_id, subject_type, subject_id, fraud_domain, policy_version,
                    schema_version, mapping_version, aggregation_version, source_outcome_record_id, evidence_window_start,
                    evidence_window_end, risk_score, risk_band, confidence_band, effective_evidence_count, disposition,
                    decisive_rule, evaluated_at, evaluation_snapshot_json)
                VALUES (?, ?, 'USER', ?, 'CONTRIBUTION_INTEGRITY', 'fraud-policy-v1', 'v1', 'v1', 'v1', ?,
                    now() - interval '1 day', now(), 100, 'LOW', 'HIGH', 1, 'NO_ACTION', 'rule', now(), '{}')
                """, UUID.randomUUID(), fraudEvaluation, subject, outcome);
        update(connection, """
                INSERT INTO pending_reward_ledger (id, evaluation_id, reward_subject_type, reward_subject_id, contribution_role,
                    source_outcome_record_id, source_contribution_id, source_parking_spot_id, evidence_group_id,
                    reward_policy_version, attribution_mapping_version, snapshot_schema_version, disposition, reward_unit,
                    calculated_amount, eligibility, primary_reason, outcome_classification, outcome_confidence_band,
                    evaluated_at, evidence_cutoff_at, contribution_json, evaluation_json)
                VALUES (?, ?, 'USER', ?, 'REPORTER', ?, ?, ?, ?, 'v1', 'v1', 'v1', 'PENDING', 'POINTS', 5, 'ELIGIBLE',
                    'CONFIRMED', 'CONFIRMED_CORRECT', 'HIGH', now(), now(), '{}', '{}')
                """, UUID.randomUUID(), UUID.randomUUID(), subject, outcome, UUID.randomUUID(), spot, spot);
        calibrationCopy(connection, "TRUST", trustEvaluation, outcome);
        calibrationCopy(connection, "FRAUD", fraudEvaluation, outcome);
    }

    private static void calibrationCopy(Connection connection, String engine, UUID evaluation, UUID outcome)
            throws SQLException {
        update(connection, """
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at,
                    observation_payload_json)
                VALUES (?, ?, ?, ?, ?, 'v1', 'v1', 'v1', 'v1', 'v1', 'v1', 'SHORT_TERM', 'cohort', 'DIRECT',
                    'HIGH', 'FINAL', now(), now(), '{}')
                """, UUID.randomUUID(), UUID.randomUUID(), engine, evaluation, outcome);
    }

    private static Map<String, Long> rows(Connection connection, UUID subject) throws SQLException {
        Map<String, Long> rows = new LinkedHashMap<>();
        rows.put("trust_snapshot", count(connection, "SELECT count(*) FROM trust_snapshot WHERE subject_id = '" + subject + "'"));
        rows.put("trust_ledger", count(connection, "SELECT count(*) FROM trust_ledger WHERE subject_id = '" + subject + "'"));
        rows.put("fraud_evaluation_ledger",
                count(connection, "SELECT count(*) FROM fraud_evaluation_ledger WHERE subject_id = '" + subject + "'"));
        rows.put("pending_reward_ledger",
                count(connection, "SELECT count(*) FROM pending_reward_ledger WHERE reward_subject_id = '" + subject + "'"));
        rows.put("calibration_observation", count(connection, """
                SELECT count(*) FROM calibration_observation c
                JOIN parking_spots s ON s.owner_user_id = '%s'
                JOIN outcome_history o ON o.parking_spot_id = s.id AND o.id = c.label_source_id
                """.formatted(subject)));
        return rows;
    }

    private static void update(Connection connection, String sql, Object... args) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) {
                statement.setObject(i + 1, args[i]);
            }
            statement.executeUpdate();
        }
    }

    private static long count(Connection connection, String sql) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql); ResultSet result = statement.executeQuery()) {
            result.next();
            return result.getLong(1);
        }
    }

    private static String currentVersion(Connection connection) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(
                        "SELECT version FROM flyway_schema_history WHERE success ORDER BY installed_rank DESC LIMIT 1");
                ResultSet result = statement.executeQuery()) {
            assertThat(result.next()).isTrue();
            return result.getString(1);
        }
    }

    private static Flyway flyway(MigrationVersion target) {
        var configuration = Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .cleanDisabled(false);
        if (target != null) {
            configuration.target(target);
        }
        return configuration.load();
    }

    private static Connection openConnection() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }
}
