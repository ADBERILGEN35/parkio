package com.parkio.parking.calibration;

import java.time.Instant;
import java.util.Collections;
import java.util.Objects;
import java.util.Optional;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * Running counts of one cohort's observations: all a report needs of them. The observations of a window
 * are added one by one as they are read, so a window of any size costs the memory of its bands, not of
 * its rows. The order they are added in does not matter.
 */
public final class CalibrationCohortTally {

    /** Observations of one predicted band whose label counts toward classification, and the positive ones. */
    public record BandCount(long positive, long total) {
        public BandCount {
            if (positive < 0 || total < positive) {
                throw new IllegalArgumentException("positive must be between 0 and total");
            }
        }
    }

    private long observations;
    private long labeled;
    private long truePositives;
    private long falsePositives;
    private long trueNegatives;
    private long falseNegatives;
    private Instant sourceWatermark;
    private final SortedMap<String, BandCount> bands = new TreeMap<>();

    public void add(CalibrationObservation observation) {
        Objects.requireNonNull(observation, "observation");
        observations++;
        if (observation.isLabeled()) {
            labeled++;
        }
        if (sourceWatermark == null || observation.labeledAt().isAfter(sourceWatermark)) {
            sourceWatermark = observation.labeledAt();
        }
        if (!observation.label().countsTowardClassificationMetrics()) {
            return;
        }
        boolean actualPositive = observation.label().labelCategory() == CalibrationLabelCategory.POSITIVE;
        if (isPredictedPositive(observation.prediction())) {
            if (actualPositive) {
                truePositives++;
            } else {
                falsePositives++;
            }
        } else if (actualPositive) {
            falseNegatives++;
        } else {
            trueNegatives++;
        }
        bands.merge(
                observation.prediction().predictedBand(),
                new BandCount(actualPositive ? 1 : 0, 1),
                (left, right) -> new BandCount(left.positive() + right.positive(), left.total() + right.total()));
    }

    public long observations() {
        return observations;
    }

    public long labeled() {
        return labeled;
    }

    /** Observations labeled positive or negative: the ones precision, recall and the bands are made of. */
    public long classified() {
        return truePositives + falsePositives + trueNegatives + falseNegatives;
    }

    public long truePositives() {
        return truePositives;
    }

    public long falsePositives() {
        return falsePositives;
    }

    public long trueNegatives() {
        return trueNegatives;
    }

    public long falseNegatives() {
        return falseNegatives;
    }

    /** The bands in name order, so two reports over the same observations list them alike. */
    public SortedMap<String, BandCount> bands() {
        return Collections.unmodifiableSortedMap(bands);
    }

    /** The latest label the counts include; empty without observations. */
    public Optional<Instant> sourceWatermark() {
        return Optional.ofNullable(sourceWatermark);
    }

    private static boolean isPredictedPositive(CalibrationPrediction prediction) {
        String category = prediction.predictedCategory();
        return "POSITIVE".equalsIgnoreCase(category)
                || "HIGH".equalsIgnoreCase(category)
                || "ELEVATED".equalsIgnoreCase(category)
                || "CRITICAL".equalsIgnoreCase(category);
    }
}
