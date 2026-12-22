package com.parkio.parking.calibration;

import java.util.Objects;
import java.util.Optional;

/**
 * What the observations of one report have in common. A classification cohort leaves the label out and
 * spans every predicted band: with the label or a single band in the key each report would hold one label
 * class or one prediction, and its precision and recall would be 0 or 100 percent by construction.
 */
public record CalibrationCohortKey(
        CalibrationEngineType engineType,
        String policyVersion,
        String predictionBand,
        Optional<CalibrationLabelCategory> labelCategory,
        CalibrationObservationHorizon horizon) {

    private static final String ANY = "*";

    /** The cohort of all predictions of one policy version, whatever their band and their label. */
    public static CalibrationCohortKey allBands(
            CalibrationEngineType engineType, String policyVersion, CalibrationObservationHorizon horizon) {
        return new CalibrationCohortKey(engineType, policyVersion, ANY, Optional.empty(), horizon);
    }

    /** @throws IllegalArgumentException if the text is not a {@link #canonicalKey()} */
    public static CalibrationCohortKey parse(String canonicalKey) {
        String[] parts = Objects.requireNonNull(canonicalKey, "canonicalKey").split("\\|", -1);
        if (parts.length != 5) {
            throw new IllegalArgumentException("Not a calibration cohort key: " + canonicalKey);
        }
        return new CalibrationCohortKey(
                CalibrationEngineType.valueOf(parts[0]),
                parts[1],
                parts[2],
                ANY.equals(parts[3]) ? Optional.empty() : Optional.of(CalibrationLabelCategory.valueOf(parts[3])),
                CalibrationObservationHorizon.valueOf(parts[4]));
    }

    public CalibrationCohortKey {
        Objects.requireNonNull(engineType, "engineType");
        Objects.requireNonNull(policyVersion, "policyVersion");
        Objects.requireNonNull(predictionBand, "predictionBand");
        Objects.requireNonNull(labelCategory, "labelCategory");
        Objects.requireNonNull(horizon, "horizon");
    }

    public String canonicalKey() {
        String labelPart = labelCategory.map(Enum::name).orElse(ANY);
        return engineType.name()
                + "|"
                + policyVersion
                + "|"
                + predictionBand
                + "|"
                + labelPart
                + "|"
                + horizon.name();
    }
}