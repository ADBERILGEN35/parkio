package com.parkio.parking.infrastructure.persistence.evaluation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationOutcomeRecord;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationOutcomeType;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationPlatform;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationProperties;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationRollupMetrics;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationRollupRecord;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationRollupService;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationSnapshot;
import com.parkio.parking.application.recommendation.ranking.evaluation.RankingEvaluationTrafficClass;
import com.parkio.parking.infrastructure.persistence.RankingEvaluationJdbcRepository;
import com.parkio.parking.infrastructure.persistence.RankingEvaluationRollupJdbcRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** The evaluation queries and the hourly rollup against the real schema. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RankingEvaluationJdbcRepositoryPostgresIT {

    private static final Instant HOUR = Instant.parse("2026-08-07T10:00:00Z");
    /** PostgreSQL refuses a statement with more bind parameters than this. */
    private static final int MAX_BIND_PARAMETERS = 65_535;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_ranking_eval_repository_it")
            .withUsername("parkio")
            .withPassword("parkio");

    private static JdbcTemplate jdbc;

    private RankingEvaluationJdbcRepository evaluations;
    private RankingEvaluationRollupJdbcRepository rollups;

    @BeforeAll
    static void migrate() {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
    }

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM ranking_evaluations");
        jdbc.update("DELETE FROM ranking_evaluation_daily_rollups");
        jdbc.update("UPDATE ranking_evaluation_rollup_watermark SET completed_through = TIMESTAMPTZ 'epoch'");
        evaluations = new RankingEvaluationJdbcRepository(jdbc, new ObjectMapper());
        rollups = new RankingEvaluationRollupJdbcRepository(jdbc);
    }

    @Test
    void readsMoreEvaluationsThanAStatementHasParameters() {
        UUID stored = UUID.randomUUID();
        evaluations.insertSnapshot(snapshot(stored, HOUR, RankingEvaluationTrafficClass.ORGANIC));
        evaluations.insertOutcome(outcome(stored, HOUR.plusSeconds(30)));
        List<UUID> ids = new ArrayList<>();
        for (int i = 0; i < MAX_BIND_PARAMETERS; i++) {
            ids.add(UUID.randomUUID());
        }
        ids.add(stored);

        assertThat(evaluations.listOutcomesForEvaluations(ids))
                .extracting(RankingEvaluationOutcomeRecord::evaluationId)
                .containsExactly(stored);
        assertThat(evaluations.listSnapshots(ids))
                .containsExactly(snapshot(stored, HOUR, RankingEvaluationTrafficClass.ORGANIC));
    }

    @Test
    void findsTheOldestEvaluationWithoutReadingTheOthers() {
        assertThat(evaluations.findOldestCreatedAt()).isEmpty();

        evaluations.insertSnapshot(snapshot(UUID.randomUUID(), HOUR, RankingEvaluationTrafficClass.UNKNOWN));
        evaluations.insertSnapshot(snapshot(
                UUID.randomUUID(), HOUR.minus(Duration.ofDays(3)), RankingEvaluationTrafficClass.UNKNOWN));

        assertThat(evaluations.findOldestCreatedAt()).contains(HOUR.minus(Duration.ofDays(3)));
    }

    @Test
    void listsOutcomesByTheirArrival() {
        UUID id = UUID.randomUUID();
        evaluations.insertSnapshot(snapshot(id, HOUR, RankingEvaluationTrafficClass.UNKNOWN));
        evaluations.insertOutcome(outcome(id, HOUR.plus(Duration.ofHours(5))));

        assertThat(evaluations.listOutcomesOccurredBetween(HOUR, HOUR.plus(Duration.ofHours(5)))).isEmpty();
        assertThat(evaluations.listOutcomesOccurredBetween(
                        HOUR.plus(Duration.ofHours(5)), HOUR.plus(Duration.ofHours(6))))
                .hasSize(1);
    }

    /** The columns an image without the traffic class writes. */
    @Test
    void aRowWrittenWithoutATrafficClassIsUnclassified() {
        UUID id = UUID.randomUUID();
        String insert = """
                INSERT INTO ranking_evaluations (
                    evaluation_id, created_at, expires_at, ranking_version, ranking_status,
                    feature_schema_version, candidate_count, inventory_partial, inventory_composition,
                    deterministic_order_json, features_json%s
                ) VALUES (?, now(), now(), 'DETERMINISTIC_V1', 'APPLIED', 'F1', 1, false, 'EMPTY', '[0]', '[]'%s)
                """;
        jdbc.update(insert.formatted("", ""), id);

        assertThat(evaluations.findSnapshot(id).orElseThrow().trafficClass())
                .isEqualTo(RankingEvaluationTrafficClass.UNKNOWN);
        assertThatThrownBy(() -> jdbc.update(insert.formatted(", traffic_class", ", 'STAFF'"), UUID.randomUUID()))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void countsALateOrganicOutcomeAndDeletesItsEvaluationOnlyAfterwards() {
        UUID id = UUID.randomUUID();
        Instant expiry = HOUR.plus(Duration.ofHours(24));
        evaluations.insertSnapshot(snapshot(id, HOUR, RankingEvaluationTrafficClass.ORGANIC));
        evaluations.insertOutcome(outcome(id, expiry.minusSeconds(60)));

        // Just expired: the hour of the late outcome is not closed yet.
        RankingEvaluationRollupService atExpiry = rollupServiceAt(expiry.plusSeconds(60));
        atExpiry.runRollupPass();
        assertThat(atExpiry.cleanupExpiredRawRespectingWatermark()).isZero();

        RankingEvaluationRollupService later = rollupServiceAt(expiry.plus(Duration.ofHours(3)));
        later.runRollupPass();
        assertThat(later.cleanupExpiredRawRespectingWatermark()).isEqualTo(1);

        assertThat(evaluations.findSnapshot(id)).isEmpty();
        List<RankingEvaluationRollupRecord> sessions = rollups
                .listRollupsBetween(HOUR, expiry.plus(Duration.ofHours(3)))
                .stream()
                .filter(row -> row.outcomeType().equals("PARKING_SESSION_ENDED"))
                .toList();
        assertThat(sessions).hasSize(1);
        assertThat(sessions.getFirst().rollupHour()).isEqualTo(expiry.minus(Duration.ofHours(1)));
        assertThat(sessions.getFirst().evidenceSource()).isEqualTo("ORGANIC");
        assertThat(sessions.getFirst().outcomeCount()).isEqualTo(1);
    }

    private RankingEvaluationRollupService rollupServiceAt(Instant now) {
        RankingEvaluationProperties properties = new RankingEvaluationProperties();
        properties.setEnabled(true);
        properties.setRollupEnabled(true);
        properties.setRollupMaxSlicesPerPass(48);
        return new RankingEvaluationRollupService(
                properties,
                evaluations,
                rollups,
                new RankingEvaluationRollupMetrics(new SimpleMeterRegistry()),
                new ObjectMapper(),
                Clock.fixed(now, ZoneOffset.UTC));
    }

    private static RankingEvaluationSnapshot snapshot(
            UUID id, Instant created, RankingEvaluationTrafficClass trafficClass) {
        return new RankingEvaluationSnapshot(
                id,
                created,
                created.plus(Duration.ofHours(24)),
                "DETERMINISTIC_V1",
                "APPLIED",
                null,
                "PARKING_SHADOW_FEATURES_V1",
                1,
                false,
                "MUNICIPAL_ONLY",
                List.of(0),
                null,
                "[]",
                null,
                null,
                trafficClass);
    }

    private static RankingEvaluationOutcomeRecord outcome(UUID id, Instant arrived) {
        return new RankingEvaluationOutcomeRecord(
                id, 0, RankingEvaluationOutcomeType.PARKING_SESSION_ENDED, arrived, RankingEvaluationPlatform.WEB, null);
    }
}
