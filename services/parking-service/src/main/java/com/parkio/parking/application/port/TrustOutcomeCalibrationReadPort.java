package com.parkio.parking.application.port;

import com.parkio.parking.application.calibration.TrustOutcomeCalibrationPair;
import java.time.Instant;
import java.util.List;

/** Read boundary for trust evaluations not yet linked to calibration observations. */
public interface TrustOutcomeCalibrationReadPort {

    /**
     * The oldest evaluations at or after {@code evaluatedFrom} that no observation copies yet, without the
     * ones set aside after failed runs.
     */
    List<TrustOutcomeCalibrationPair> findUnobservedTrustOutcomePairs(Instant evaluatedFrom, int limit);
}
