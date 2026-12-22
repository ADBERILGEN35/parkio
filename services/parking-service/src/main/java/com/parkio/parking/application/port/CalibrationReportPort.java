package com.parkio.parking.application.port;

import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.calibration.CalibrationReport;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Append-only calibration report boundary. */
public interface CalibrationReportPort {

    /** @return false when the cohort's window already has a report; nothing is written then */
    boolean append(CalibrationReport report);

    Optional<CalibrationReport> findByReportId(UUID reportId);

    Optional<CalibrationReport> findLatestByEngineAndPolicy(CalibrationEngineType engineType, String policyVersion);

    /**
     * The oldest UTC day of one of the engine's cohorts that needs a report: it holds observations, has no
     * report of this calibration policy yet, and none of its observations was stored at or after
     * {@code settledBefore}.
     *
     * @param firstDay the first day looked at (its start, UTC)
     * @param lastDay  the last day looked at (its start, UTC)
     */
    Optional<DueCalibrationWindow> findDueWindow(
            CalibrationEngineType engineType,
            String calibrationPolicyVersion,
            Instant firstDay,
            Instant lastDay,
            Instant settledBefore);
}
