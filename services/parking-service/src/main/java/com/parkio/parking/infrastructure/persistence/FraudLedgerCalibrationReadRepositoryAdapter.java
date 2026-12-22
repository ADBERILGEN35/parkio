package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.calibration.FraudLedgerCalibrationCandidate;
import com.parkio.parking.application.port.FraudLedgerCalibrationReadPort;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class FraudLedgerCalibrationReadRepositoryAdapter implements FraudLedgerCalibrationReadPort {

    /** Observed once, by the table's unique key alone, as in {@link TrustOutcomeCalibrationReadRepositoryAdapter}. */
    private static final String FIND_UNOBSERVED = """
            SELECT
                fel.evaluation_id,
                fel.subject_id,
                fel.source_outcome_record_id,
                fel.policy_version,
                fel.schema_version,
                fel.mapping_version,
                fel.aggregation_version,
                fel.risk_band,
                fel.disposition,
                fel.evaluated_at
            FROM fraud_evaluation_ledger fel
            WHERE fel.evaluated_at >= ?
              AND NOT EXISTS (
                SELECT 1 FROM calibration_observation co
                WHERE co.engine_type = 'FRAUD'
                  AND co.source_evaluation_id = fel.evaluation_id
                  AND co.label_source_id = fel.source_outcome_record_id)
              AND NOT EXISTS (
                SELECT 1 FROM fraud_calibration_attempts a
                WHERE a.evaluation_id = fel.evaluation_id AND a.next_attempt_at > now())
            ORDER BY fel.evaluated_at, fel.id
            LIMIT ?
            """;

    private final JdbcTemplate jdbc;

    public FraudLedgerCalibrationReadRepositoryAdapter(JdbcTemplate jdbc) {
        this.jdbc = Objects.requireNonNull(jdbc, "jdbc");
    }

    @Override
    public List<FraudLedgerCalibrationCandidate> findUnobservedFraudEvaluations(Instant evaluatedFrom, int limit) {
        return jdbc.query(FIND_UNOBSERVED, (rs, row) -> candidate(rs), Timestamp.from(evaluatedFrom), limit);
    }

    private static FraudLedgerCalibrationCandidate candidate(ResultSet rs) throws SQLException {
        return new FraudLedgerCalibrationCandidate(
                rs.getObject("evaluation_id", UUID.class),
                rs.getObject("subject_id", UUID.class),
                rs.getObject("source_outcome_record_id", UUID.class),
                rs.getString("policy_version"),
                rs.getString("schema_version"),
                rs.getString("mapping_version"),
                rs.getString("aggregation_version"),
                rs.getString("risk_band"),
                rs.getString("disposition"),
                rs.getTimestamp("evaluated_at").toInstant());
    }
}
