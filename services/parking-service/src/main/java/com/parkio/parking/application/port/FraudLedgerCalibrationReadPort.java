package com.parkio.parking.application.port;

import com.parkio.parking.application.calibration.FraudLedgerCalibrationCandidate;
import java.time.Instant;
import java.util.List;

/** Read boundary for fraud ledger evaluations not yet linked to calibration observations. */
public interface FraudLedgerCalibrationReadPort {

    /**
     * The oldest evaluations at or after {@code evaluatedFrom} that no observation copies yet, without the
     * ones set aside after failed runs.
     */
    List<FraudLedgerCalibrationCandidate> findUnobservedFraudEvaluations(Instant evaluatedFrom, int limit);
}
