package com.parkio.parking.infrastructure.persistence;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.calibration.TrustOutcomeCalibrationPair;
import com.parkio.parking.application.port.TrustOutcomeCalibrationReadPort;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class TrustOutcomeCalibrationReadRepositoryAdapter implements TrustOutcomeCalibrationReadPort {

    /**
     * An evaluation is observed once, whatever calibration version wrote the observation: the test is the
     * table's unique key and nothing more. With a version in it, every row of an earlier version would come
     * back at each run and collide with that key.
     */
    private static final String FIND_UNOBSERVED = """
            SELECT
                tl.evaluation_id,
                tl.subject_id,
                oh.id AS source_outcome_id,
                tl.trust_policy_version,
                tl.snapshot_schema_version,
                tl.attribution_mapping_version,
                tl.previous_snapshot_json,
                oh.classification,
                tl.attribution_quality,
                tl.evaluated_at,
                oh.evaluated_at AS labeled_at
            FROM trust_ledger tl
            JOIN outcome_history oh ON oh.id = tl.source_outcome_record_id
            WHERE tl.evaluated_at >= ?
              AND NOT EXISTS (
                SELECT 1 FROM calibration_observation co
                WHERE co.engine_type = 'TRUST'
                  AND co.source_evaluation_id = tl.evaluation_id
                  AND co.label_source_id = oh.id)
              AND NOT EXISTS (
                SELECT 1 FROM trust_calibration_attempts a
                WHERE a.evaluation_id = tl.evaluation_id AND a.next_attempt_at > now())
            ORDER BY tl.evaluated_at, tl.id
            LIMIT ?
            """;

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;

    public TrustOutcomeCalibrationReadRepositoryAdapter(JdbcTemplate jdbc, ObjectMapper objectMapper) {
        this.jdbc = Objects.requireNonNull(jdbc, "jdbc");
        this.objectMapper = Objects.requireNonNull(objectMapper, "objectMapper");
    }

    @Override
    public List<TrustOutcomeCalibrationPair> findUnobservedTrustOutcomePairs(Instant evaluatedFrom, int limit) {
        return jdbc.query(FIND_UNOBSERVED, (rs, row) -> pair(rs), Timestamp.from(evaluatedFrom), limit);
    }

    private TrustOutcomeCalibrationPair pair(ResultSet rs) throws SQLException {
        return new TrustOutcomeCalibrationPair(
                rs.getObject("evaluation_id", UUID.class),
                rs.getObject("subject_id", UUID.class),
                rs.getObject("source_outcome_id", UUID.class),
                rs.getString("trust_policy_version"),
                rs.getString("snapshot_schema_version"),
                rs.getString("attribution_mapping_version"),
                level(rs.getString("previous_snapshot_json")),
                rs.getString("classification"),
                rs.getString("attribution_quality"),
                rs.getTimestamp("evaluated_at").toInstant(),
                rs.getTimestamp("labeled_at").toInstant());
    }

    /** Empty when the snapshot cannot be read: that fails its own row, not the batch. */
    private Optional<String> level(String snapshotJson) {
        try {
            return Optional.ofNullable(objectMapper.readTree(snapshotJson).path("level").textValue());
        } catch (JsonProcessingException ex) {
            return Optional.empty();
        }
    }
}
