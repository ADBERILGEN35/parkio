package com.parkio.parking.calibration;

import java.util.Objects;

/** A report and the counts of its cohort read again from the stored observations: what a replay needs. */
public record CalibrationSnapshot(
        CalibrationSnapshotSchemaVersion schemaVersion,
        CalibrationMappingVersion mappingVersion,
        CalibrationPolicyConfig policyConfig,
        CalibrationReport report,
        CalibrationCohortTally tally) {

    public CalibrationSnapshot {
        Objects.requireNonNull(schemaVersion, "schemaVersion");
        Objects.requireNonNull(mappingVersion, "mappingVersion");
        Objects.requireNonNull(policyConfig, "policyConfig");
        Objects.requireNonNull(report, "report");
        Objects.requireNonNull(tally, "tally");
    }
}