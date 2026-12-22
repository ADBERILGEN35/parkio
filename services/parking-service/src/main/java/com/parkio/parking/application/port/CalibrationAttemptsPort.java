package com.parkio.parking.application.port;

import com.parkio.parking.application.calibration.CalibrationFailureStage;
import com.parkio.parking.calibration.CalibrationEngineType;
import java.util.UUID;

/**
 * Failed runs of the calibration job per ledger row. After {@code parkio.lifecycle.calibration.max-attempts}
 * in a row the finders leave the row out for a day at a time.
 */
public interface CalibrationAttemptsPort {

    /**
     * Whether the ledger row is still there, and keeps it there until the caller's transaction ends. The copy
     * has no foreign key to it: a copy stored after an erasure or a retention job deleted the row could never
     * be found again by an erasure (D-C1).
     */
    boolean holdEvaluation(CalibrationEngineType engineType, UUID evaluationId);

    /** One more failed run, in its own transaction. */
    void recordFailure(CalibrationEngineType engineType, UUID evaluationId, CalibrationFailureStage stage);

    /** The row went through: in the caller's transaction. */
    void clear(CalibrationEngineType engineType, UUID evaluationId);
}
