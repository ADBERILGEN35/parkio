package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.calibration.CalibrationFailureStage;
import com.parkio.parking.application.port.CalibrationAttemptsPort;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.calibration.CalibrationEngineType;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * One table per ledger (V56), so each row has a foreign key to its ledger row and goes with it: the
 * evaluation id is derived from the user's id, and an account erasure deletes the ledger rows (D-C1).
 */
@Component
public class CalibrationAttemptsAdapter implements CalibrationAttemptsPort {

    private static final Logger log = LoggerFactory.getLogger(CalibrationAttemptsAdapter.class);

    private static final Map<CalibrationEngineType, String> LEDGERS = Map.of(
            CalibrationEngineType.TRUST, "trust_ledger",
            CalibrationEngineType.FRAUD, "fraud_evaluation_ledger");

    private final JdbcTemplate jdbc;
    private final Map<CalibrationEngineType, ShadowOutcomeAttempts> attempts;
    private final ContinuousCalibrationObserverPort observer;

    public CalibrationAttemptsAdapter(
            JdbcTemplate jdbc,
            PlatformTransactionManager transactionManager,
            ContinuousCalibrationObserverPort observer,
            @Value("${parkio.lifecycle.calibration.max-attempts:3}") int maxAttempts) {
        this.jdbc = jdbc;
        int runs = Math.max(1, maxAttempts);
        this.attempts = Map.of(
                CalibrationEngineType.TRUST, new ShadowOutcomeAttempts(
                        "trust_calibration_attempts", "evaluation_id", runs, jdbc, transactionManager),
                CalibrationEngineType.FRAUD, new ShadowOutcomeAttempts(
                        "fraud_calibration_attempts", "evaluation_id", runs, jdbc, transactionManager));
        this.observer = observer;
    }

    @Override
    public boolean holdEvaluation(CalibrationEngineType engineType, UUID evaluationId) {
        return !jdbc.queryForList("SELECT 1 FROM " + LEDGERS.get(engineType)
                + " WHERE evaluation_id = ? FOR KEY SHARE", Integer.class, evaluationId).isEmpty();
    }

    @Override
    public void recordFailure(CalibrationEngineType engineType, UUID evaluationId, CalibrationFailureStage stage) {
        if (attempts.get(engineType).recordFailure(evaluationId, stage.name())) {
            observer.recordEvaluationSetAside(engineType);
            log.warn("Calibration set an evaluation aside for a day engine={} evaluationId={} stage={}",
                    engineType, evaluationId, stage);
        }
    }

    @Override
    public void clear(CalibrationEngineType engineType, UUID evaluationId) {
        attempts.get(engineType).clear(evaluationId);
    }
}
