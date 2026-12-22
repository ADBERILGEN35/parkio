package com.parkio.parking.application.calibration;

import com.parkio.parking.calibration.CalibrationEngineType;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/**
 * Trust evaluation paired with durable outcome label material for calibration.
 *
 * @param trustLevelBefore the reporter's trust level before this outcome was applied; the level after it
 *                         already contains the label. Empty when the stored snapshot cannot be read.
 */
public record TrustOutcomeCalibrationPair(
        UUID evaluationId,
        UUID subjectId,
        UUID sourceOutcomeId,
        String trustPolicyVersion,
        String snapshotSchemaVersion,
        String attributionMappingVersion,
        Optional<String> trustLevelBefore,
        String outcomeClassification,
        String attributionQuality,
        Instant evaluatedAt,
        Instant labeledAt) implements CalibrationCandidate {

    public TrustOutcomeCalibrationPair {
        Objects.requireNonNull(evaluationId, "evaluationId");
        Objects.requireNonNull(subjectId, "subjectId");
        Objects.requireNonNull(sourceOutcomeId, "sourceOutcomeId");
        Objects.requireNonNull(trustPolicyVersion, "trustPolicyVersion");
        Objects.requireNonNull(snapshotSchemaVersion, "snapshotSchemaVersion");
        Objects.requireNonNull(attributionMappingVersion, "attributionMappingVersion");
        Objects.requireNonNull(trustLevelBefore, "trustLevelBefore");
        Objects.requireNonNull(outcomeClassification, "outcomeClassification");
        Objects.requireNonNull(attributionQuality, "attributionQuality");
        Objects.requireNonNull(evaluatedAt, "evaluatedAt");
        Objects.requireNonNull(labeledAt, "labeledAt");
    }

    @Override
    public CalibrationEngineType engineType() {
        return CalibrationEngineType.TRUST;
    }
}
