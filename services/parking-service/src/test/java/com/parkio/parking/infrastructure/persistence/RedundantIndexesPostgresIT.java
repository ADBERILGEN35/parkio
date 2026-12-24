package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.PostgisTestImages;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** Every index costs each write of its table; one whose work another index does gives nothing back for it. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RedundantIndexesPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrate() {
        Flyway.configure()
                .dataSource(POSTGIS.getJdbcUrl(), POSTGIS.getUsername(), POSTGIS.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(
                POSTGIS.getJdbcUrl(), POSTGIS.getUsername(), POSTGIS.getPassword()));
    }

    /**
     * A unique index is left out as the shorter one of a pair, as it also keeps a rule, and a partial one, as it
     * leaves rows out. The three named are of the fraud shadow and the ranking evaluation, which are switched off.
     */
    @Test
    void noIndexIsTheBeginningOfAnotherOne() {
        assertThat(jdbc.queryForList("""
                SELECT shorter.indrelid::regclass || ': ' || shorter.indexrelid::regclass || ' is the beginning of '
                       || longer.indexrelid::regclass
                FROM pg_index shorter
                JOIN pg_index longer ON longer.indrelid = shorter.indrelid AND longer.indexrelid <> shorter.indexrelid
                JOIN pg_class shorter_class ON shorter_class.oid = shorter.indexrelid
                JOIN pg_class longer_class ON longer_class.oid = longer.indexrelid
                WHERE shorter_class.relnamespace = 'public'::regnamespace
                  AND shorter_class.relam = longer_class.relam
                  AND NOT shorter.indisunique AND shorter.indpred IS NULL
                  AND shorter.indexprs IS NULL AND longer.indexprs IS NULL
                  AND longer.indpred IS NULL
                  AND longer.indkey::text || ' ' LIKE shorter.indkey::text || ' %'
                  AND shorter_class.relname NOT IN ('idx_fraud_evaluation_ledger_outcome',
                      'idx_ranking_evaluation_daily_rollups_hour', 'idx_ranking_evaluation_outcomes_evaluation_id')
                ORDER BY 1
                """, String.class)).isEmpty();
    }

    @Test
    void indexesNoQueryUsesAreGone() {
        assertThat(jdbc.queryForList("""
                SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
                    'idx_parking_spots_location', 'idx_parking_spots_activated_at',
                    'idx_parking_spots_review_sla_breached', 'idx_parking_spots_rejection_reason_code',
                    'idx_parking_spots_last_ai_policy_version', 'idx_parking_spot_verifications_spot',
                    'idx_outbox_events_unpublished', 'uq_idempotency_scope', 'idx_parking_sessions_location',
                    'idx_trust_ledger_policy', 'idx_trust_snapshot_subject_domain')
                ORDER BY 1
                """, String.class)).isEmpty();
        // Production reads through this one, although another index of the table begins with the spot as well.
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM pg_indexes WHERE indexname = 'idx_outcome_history_cutoff'", Long.class)).isOne();
    }

    /** The two indexes that production had used a few times: a unique index that begins the same way takes over. */
    @Test
    void lookupsOfTheDroppedIndexesAreServedByTheUniqueOnes() {
        jdbc.execute("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, suitable_vehicle_types,
                    parking_context, legal_status, status, moderation_deadline_at)
                SELECT md5('spot' || n)::uuid, gen_random_uuid(), gen_random_uuid(), 38.42, 27.14, 'CAR', 'STREET',
                    'LEGAL', 'EXPIRED', now()
                FROM generate_series(1, 10000) AS n
                """);
        jdbc.execute("""
                INSERT INTO parking_spot_verifications (id, spot_id, verifier_user_id, result, created_at)
                SELECT gen_random_uuid(), md5('spot' || (n % 10000 + 1))::uuid, gen_random_uuid(), 'AVAILABLE',
                    now() - n * interval '1 minute'
                FROM generate_series(1, 30000) AS n
                """);
        jdbc.execute("""
                INSERT INTO trust_snapshot (id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, last_evaluated_at, snapshot_json)
                SELECT gen_random_uuid(), 'REPORTER', md5('reporter' || n)::uuid, 'PARKING_REPORT_ACCURACY',
                    'trust-policy-v1', 'trust-snapshot-v1', now(), '{}'
                FROM generate_series(1, 30000) AS n
                """);
        jdbc.execute("ANALYZE parking_spots, parking_spot_verifications, trust_snapshot");

        assertThat(plan("SELECT * FROM parking_spot_verifications WHERE spot_id = md5('spot7')::uuid "
                + "AND created_at <= now() ORDER BY created_at, id"))
                .contains("uq_parking_spot_verifications_spot_user");
        assertThat(plan("DELETE FROM parking_spot_verifications WHERE spot_id = md5('spot7')::uuid"))
                .contains("uq_parking_spot_verifications_spot_user");
        assertThat(plan("SELECT * FROM trust_snapshot WHERE subject_type = 'REPORTER' "
                + "AND subject_id = md5('reporter7')::uuid AND trust_domain = 'PARKING_REPORT_ACCURACY' FOR UPDATE"))
                .containsPattern("uq_trust_snapshot_subject_domain|idx_trust_snapshot_subject_id");
    }

    private static String plan(String sql) {
        return String.join("\n", jdbc.queryForList("EXPLAIN " + sql, String.class));
    }
}
