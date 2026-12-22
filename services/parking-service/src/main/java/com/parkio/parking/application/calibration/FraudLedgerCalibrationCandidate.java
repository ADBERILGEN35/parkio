package com.parkio.parking.application.calibration;

import com.parkio.parking.calibration.CalibrationEngineType;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** Fraud ledger evaluation candidate for continuous calibration. */
public record FraudLedgerCalibrationCandidate(
        UUID evaluationId,
        UUID subjectId,
        UUID sourceOutcomeId,
        String fraudPolicyVersion,
        String schemaVersion,
        String mappingVersion,
        String aggregationVersion,
        String riskBand,
        String disposition,
        Instant evaluatedAt) implements CalibrationCandidate {

    public FraudLedgerCalibrationCandidate {
        Objects.requireNonNull(evaluationId, "evaluationId");
        Objects.requireNonNull(subjectId, "subjectId");
        Objects.requireNonNull(sourceOutcomeId, "sourceOutcomeId");
        Objects.requireNonNull(fraudPolicyVersion, "fraudPolicyVersion");
        Objects.requireNonNull(schemaVersion, "schemaVersion");
        Objects.requireNonNull(mappingVersion, "mappingVersion");
        Objects.requireNonNull(aggregationVersion, "aggregationVersion");
        Objects.requireNonNull(riskBand, "riskBand");
        Objects.requireNonNull(disposition, "disposition");
        Objects.requireNonNull(evaluatedAt, "evaluatedAt");
    }

    @Override
    public CalibrationEngineType engineType() {
        return CalibrationEngineType.FRAUD;
    }
}
