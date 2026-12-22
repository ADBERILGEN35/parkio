package com.parkio.parking.application.calibration;

import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationWindow;
import java.util.Objects;

/** A window of one cohort that is over, holds observations and has no report yet. */
public record DueCalibrationWindow(CalibrationCohortKey cohort, CalibrationWindow window) {

    public DueCalibrationWindow {
        Objects.requireNonNull(cohort, "cohort");
        Objects.requireNonNull(window, "window");
    }
}
