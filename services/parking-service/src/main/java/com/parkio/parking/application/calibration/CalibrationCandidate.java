package com.parkio.parking.application.calibration;

import com.parkio.parking.calibration.CalibrationEngineType;
import java.time.Instant;
import java.util.UUID;

/**
 * A ledger row no calibration observation copies yet. The values are the row's own text: a value the
 * running image does not know fails that row when it is turned into an observation, not the read of the
 * whole batch.
 */
public sealed interface CalibrationCandidate permits TrustOutcomeCalibrationPair, FraudLedgerCalibrationCandidate {

    CalibrationEngineType engineType();

    /** The ledger row's evaluation id. */
    UUID evaluationId();

    /** The user the row is about; nothing is copied for them once their account is erased. */
    UUID subjectId();

    UUID sourceOutcomeId();

    Instant evaluatedAt();
}
