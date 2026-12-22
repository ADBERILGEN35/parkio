package com.parkio.parking.application.port;

import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationObservation;
import com.parkio.parking.calibration.CalibrationWindow;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;

/** Append-only calibration observation boundary. */
public interface CalibrationObservationPort {

    /** @return false when the evaluation and its label already have an observation; nothing is written then */
    boolean append(CalibrationObservation observation);

    Optional<CalibrationObservation> findByObservationId(UUID observationId);

    /**
     * Hands over the cohort's observations predicted in the window, its end excluded, one by one. They are
     * read in pages, so the window's size does not set the memory needed.
     */
    void forEachInWindow(CalibrationCohortKey cohort, CalibrationWindow window, Consumer<CalibrationObservation> consumer);
}
