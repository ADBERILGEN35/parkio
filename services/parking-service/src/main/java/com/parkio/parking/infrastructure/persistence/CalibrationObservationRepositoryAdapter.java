package com.parkio.parking.infrastructure.persistence;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.CalibrationObservationPort;
import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationObservation;
import com.parkio.parking.calibration.CalibrationWindow;
import com.parkio.parking.infrastructure.persistence.calibration.CalibrationPersistenceMapper;
import com.parkio.parking.infrastructure.persistence.entity.CalibrationObservationEntity;
import com.parkio.parking.infrastructure.persistence.jpa.CalibrationObservationJpaRepository;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class CalibrationObservationRepositoryAdapter implements CalibrationObservationPort {

    /** Observations read at once; each carries its JSON payload. */
    static final int PAGE_SIZE = 500;

    /** Through the (cohort_key, predicted_at, id) index of V26. */
    private static final String FIND_PAGE = """
            SELECT * FROM calibration_observation
            WHERE cohort_key = ? AND predicted_at < ? AND (predicted_at, id) > (?, ?)
            ORDER BY predicted_at, id
            LIMIT ?
            """;

    private final CalibrationObservationJpaRepository jpa;
    private final CalibrationPersistenceMapper mapper;
    private final JdbcTemplate jdbc;

    public CalibrationObservationRepositoryAdapter(
            CalibrationObservationJpaRepository jpa,
            ObjectMapper objectMapper,
            JdbcTemplate jdbc) {
        this.jpa = jpa;
        this.mapper = new CalibrationPersistenceMapper(objectMapper);
        this.jdbc = jdbc;
    }

    @Override
    public boolean append(CalibrationObservation observation) {
        var entity = mapper.toEntity(observation);
        int inserted = jdbc.update(
                """
                INSERT INTO calibration_observation (
                    id,
                    observation_id,
                    engine_type,
                    source_evaluation_id,
                    label_source_id,
                    policy_version,
                    schema_version,
                    mapping_version,
                    aggregation_version,
                    calibration_mapping_version,
                    calibration_policy_version,
                    observation_horizon,
                    cohort_key,
                    attribution_quality,
                    label_quality,
                    label_finality,
                    predicted_at,
                    labeled_at,
                    created_at,
                    observation_payload_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT DO NOTHING
                """,
                entity.getId(),
                entity.getObservationId(),
                entity.getEngineType(),
                entity.getSourceEvaluationId(),
                entity.getLabelSourceId(),
                entity.getPolicyVersion(),
                entity.getSchemaVersion(),
                entity.getMappingVersion(),
                entity.getAggregationVersion(),
                entity.getCalibrationMappingVersion(),
                entity.getCalibrationPolicyVersion(),
                entity.getObservationHorizon(),
                entity.getCohortKey(),
                entity.getAttributionQuality(),
                entity.getLabelQuality(),
                entity.getLabelFinality(),
                Timestamp.from(entity.getPredictedAt()),
                Timestamp.from(entity.getLabeledAt()),
                Timestamp.from(entity.getCreatedAt()),
                entity.getObservationPayloadJson());
        return inserted == 1;
    }

    @Override
    public Optional<CalibrationObservation> findByObservationId(UUID observationId) {
        return jpa.findByObservationId(observationId).map(mapper::toObservationDomain);
    }

    @Override
    public void forEachInWindow(
            CalibrationCohortKey cohort, CalibrationWindow window, Consumer<CalibrationObservation> consumer) {
        Timestamp end = Timestamp.from(window.end());
        // Before every row of the window: no observation has the nil id.
        Timestamp afterPredictedAt = Timestamp.from(window.start());
        UUID afterId = new UUID(0, 0);
        List<CalibrationObservationEntity> page;
        do {
            page = jdbc.query(FIND_PAGE, CalibrationObservationRepositoryAdapter::entity,
                    cohort.canonicalKey(), end, afterPredictedAt, afterId, PAGE_SIZE);
            for (CalibrationObservationEntity entity : page) {
                consumer.accept(mapper.toObservationDomain(entity));
            }
            if (!page.isEmpty()) {
                afterPredictedAt = Timestamp.from(page.getLast().getPredictedAt());
                afterId = page.getLast().getId();
            }
        } while (page.size() == PAGE_SIZE);
    }

    private static CalibrationObservationEntity entity(ResultSet rs, int row) throws SQLException {
        return new CalibrationObservationEntity(
                rs.getObject("id", UUID.class),
                rs.getObject("observation_id", UUID.class),
                rs.getString("engine_type"),
                rs.getObject("source_evaluation_id", UUID.class),
                rs.getObject("label_source_id", UUID.class),
                rs.getString("policy_version"),
                rs.getString("schema_version"),
                rs.getString("mapping_version"),
                rs.getString("aggregation_version"),
                rs.getString("calibration_mapping_version"),
                rs.getString("calibration_policy_version"),
                rs.getString("observation_horizon"),
                rs.getString("cohort_key"),
                rs.getString("attribution_quality"),
                rs.getString("label_quality"),
                rs.getString("label_finality"),
                rs.getTimestamp("predicted_at").toInstant(),
                rs.getTimestamp("labeled_at").toInstant(),
                rs.getTimestamp("created_at").toInstant(),
                rs.getString("observation_payload_json"));
    }
}
