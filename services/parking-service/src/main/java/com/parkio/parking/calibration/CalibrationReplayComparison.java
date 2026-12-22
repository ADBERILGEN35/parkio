package com.parkio.parking.calibration;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * A stored report next to the report its observations give when they are read again.
 *
 * @param compared   how many figures were compared
 * @param mismatches the figures that differ, by name; never more than {@code compared}
 */
public record CalibrationReplayComparison(
        CalibrationReport original, CalibrationReport replayed, int compared, List<String> mismatches) {

    public CalibrationReplayComparison {
        Objects.requireNonNull(original, "original");
        Objects.requireNonNull(replayed, "replayed");
        Objects.requireNonNull(mismatches, "mismatches");
        mismatches = List.copyOf(mismatches);
        if (mismatches.size() > compared) {
            throw new IllegalArgumentException("more mismatches than compared figures");
        }
    }

    public boolean identical() {
        return mismatches.isEmpty();
    }

    /** Every figure but {@code REPLAY_MATCH_RATE}, which is the result of this comparison. */
    public static CalibrationReplayComparison of(CalibrationReport original, CalibrationReport replayed) {
        List<String> mismatches = new ArrayList<>();
        int compared = 3;
        if (original.reportStatus() != replayed.reportStatus()) {
            mismatches.add("reportStatus:" + original.reportStatus() + "->" + replayed.reportStatus());
        }
        if (original.observationCount() != replayed.observationCount()) {
            mismatches.add("observationCount:" + original.observationCount() + "->" + replayed.observationCount());
        }
        if (original.labeledCount() != replayed.labeledCount()) {
            mismatches.add("labeledCount:" + original.labeledCount() + "->" + replayed.labeledCount());
        }
        for (CalibrationMetricType type : CalibrationMetricType.values()) {
            if (type == CalibrationMetricType.REPLAY_MATCH_RATE) {
                continue;
            }
            // All of a type: the rate by band is one metric per band.
            List<CalibrationMetricValue> originalMetrics = metricsOf(original, type);
            List<CalibrationMetricValue> replayedMetrics = metricsOf(replayed, type);
            if (originalMetrics.isEmpty() && replayedMetrics.isEmpty()) {
                continue;
            }
            compared++;
            if (!originalMetrics.equals(replayedMetrics)) {
                mismatches.add("metric:" + type.name());
            }
        }
        return new CalibrationReplayComparison(original, replayed, compared, mismatches);
    }

    private static List<CalibrationMetricValue> metricsOf(CalibrationReport report, CalibrationMetricType type) {
        return report.metrics().stream().filter(metric -> metric.type() == type).toList();
    }
}
