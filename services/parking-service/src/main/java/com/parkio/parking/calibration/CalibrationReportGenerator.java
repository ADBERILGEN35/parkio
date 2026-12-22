package com.parkio.parking.calibration;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

public final class CalibrationReportGenerator {

    private CalibrationReportGenerator() {}

    public static CalibrationReport generate(
            UUID reportId,
            CalibrationEngineType engineType,
            Optional<String> baselinePolicyVersion,
            Optional<String> candidatePolicyVersion,
            CalibrationPolicyConfig policyConfig,
            CalibrationWindow window,
            CalibrationCohortKey cohortKey,
            CalibrationCohortTally tally,
            Instant sourceWatermark,
            Instant generatedAt) {
        Objects.requireNonNull(reportId, "reportId");
        Objects.requireNonNull(engineType, "engineType");
        Objects.requireNonNull(baselinePolicyVersion, "baselinePolicyVersion");
        Objects.requireNonNull(candidatePolicyVersion, "candidatePolicyVersion");
        Objects.requireNonNull(policyConfig, "policyConfig");
        Objects.requireNonNull(window, "window");
        Objects.requireNonNull(cohortKey, "cohortKey");
        Objects.requireNonNull(tally, "tally");
        Objects.requireNonNull(sourceWatermark, "sourceWatermark");
        Objects.requireNonNull(generatedAt, "generatedAt");
        if (!CalibrationPolicyConfig.POLICY_VERSION.equals(policyConfig.policyVersion())) {
            throw new UnsupportedCalibrationPolicyVersionException(policyConfig.policyVersion());
        }

        long observationCount = tally.observations();
        long labeledCount = tally.labeled();
        CalibrationReportStatus reportStatus = observationCount < policyConfig.minimumObservations()
                ? CalibrationReportStatus.INSUFFICIENT_DATA
                : CalibrationReportStatus.GENERATED;

        List<CalibrationMetricValue> metrics = new ArrayList<>();
        metrics.add(CalibrationMetricValue.ratio(
                CalibrationMetricType.OBSERVATION_COUNT, observationCount, 1L, Optional.empty()));
        metrics.add(CalibrationMetricValue.ratio(
                CalibrationMetricType.LABELED_COUNT, labeledCount, 1L, Optional.empty()));
        metrics.add(labelCoverageMetric(observationCount, labeledCount, policyConfig));
        metrics.add(classificationMetric(CalibrationMetricType.PRECISION, tally, policyConfig, reportStatus));
        metrics.add(classificationMetric(CalibrationMetricType.RECALL, tally, policyConfig, reportStatus));
        metrics.add(classificationMetric(CalibrationMetricType.SPECIFICITY, tally, policyConfig, reportStatus));
        metrics.add(classificationMetric(CalibrationMetricType.FALSE_POSITIVE_RATE, tally, policyConfig, reportStatus));
        metrics.addAll(bandCalibrationMetrics(engineType, tally, policyConfig));
        metrics.add(CalibrationMetricValue.notApplicable(
                CalibrationMetricType.REPLAY_MATCH_RATE, "report not replayed yet"));
        metrics.add(driftStatusMetric(baselinePolicyVersion, candidatePolicyVersion, reportStatus));

        return new CalibrationReport(
                reportId,
                engineType,
                baselinePolicyVersion,
                candidatePolicyVersion,
                policyConfig.policyVersion(),
                window,
                cohortKey,
                observationCount,
                labeledCount,
                metrics,
                reportStatus,
                sourceWatermark,
                generatedAt);
    }

    public static CalibrationReport regenerate(CalibrationSnapshot snapshot, Instant generatedAt) {
        Objects.requireNonNull(snapshot, "snapshot");
        Objects.requireNonNull(generatedAt, "generatedAt");
        CalibrationReport original = snapshot.report();
        return generate(
                original.reportId(),
                original.engineType(),
                original.baselinePolicyVersion(),
                original.candidatePolicyVersion(),
                snapshot.policyConfig(),
                original.window(),
                original.cohortKey(),
                snapshot.tally(),
                original.sourceWatermark(),
                generatedAt);
    }

    /**
     * The report with the result of its replay as {@code REPLAY_MATCH_RATE}: the compared figures the
     * replay gave again, over all compared figures. Readiness reads it from there.
     */
    public static CalibrationReport withReplay(CalibrationReport report, CalibrationReplayComparison comparison) {
        Objects.requireNonNull(report, "report");
        Objects.requireNonNull(comparison, "comparison");
        CalibrationMetricValue matchRate = CalibrationMetricValue.ratio(
                CalibrationMetricType.REPLAY_MATCH_RATE,
                comparison.compared() - comparison.mismatches().size(),
                comparison.compared(),
                Optional.empty());
        return new CalibrationReport(
                report.reportId(),
                report.engineType(),
                report.baselinePolicyVersion(),
                report.candidatePolicyVersion(),
                report.calibrationPolicyVersion(),
                report.window(),
                report.cohortKey(),
                report.observationCount(),
                report.labeledCount(),
                report.metrics().stream()
                        .map(metric -> metric.type() == CalibrationMetricType.REPLAY_MATCH_RATE ? matchRate : metric)
                        .toList(),
                report.reportStatus(),
                report.sourceWatermark(),
                report.generatedAt());
    }

    private static CalibrationMetricValue labelCoverageMetric(
            long observationCount, long labeledCount, CalibrationPolicyConfig policyConfig) {
        if (observationCount < policyConfig.minimumObservations()) {
            return CalibrationMetricValue.insufficientData(
                    CalibrationMetricType.LABEL_COVERAGE, labeledCount, observationCount);
        }
        return CalibrationMetricValue.ratio(
                CalibrationMetricType.LABEL_COVERAGE, labeledCount, observationCount, Optional.empty());
    }

    private static CalibrationMetricValue classificationMetric(
            CalibrationMetricType type,
            CalibrationCohortTally tally,
            CalibrationPolicyConfig policyConfig,
            CalibrationReportStatus reportStatus) {
        if (reportStatus == CalibrationReportStatus.INSUFFICIENT_DATA) {
            return CalibrationMetricValue.insufficientData(type, 0L, tally.observations());
        }
        if (tally.classified() == 0) {
            return CalibrationMetricValue.notApplicable(type, "classification metrics require labeled observations");
        }
        long numerator;
        long denominator;
        switch (type) {
            case PRECISION -> {
                numerator = tally.truePositives();
                denominator = tally.truePositives() + tally.falsePositives();
            }
            case RECALL -> {
                numerator = tally.truePositives();
                denominator = tally.truePositives() + tally.falseNegatives();
            }
            case SPECIFICITY -> {
                numerator = tally.trueNegatives();
                denominator = tally.trueNegatives() + tally.falsePositives();
            }
            case FALSE_POSITIVE_RATE -> {
                numerator = tally.falsePositives();
                denominator = tally.falsePositives() + tally.trueNegatives();
            }
            default -> throw new IllegalStateException("Not a classification metric: " + type);
        }
        if (denominator < policyConfig.minimumLabeledObservations()) {
            return CalibrationMetricValue.insufficientData(type, numerator, denominator);
        }
        return CalibrationMetricValue.ratio(type, numerator, denominator, Optional.empty());
    }

    private static List<CalibrationMetricValue> bandCalibrationMetrics(
            CalibrationEngineType engineType,
            CalibrationCohortTally tally,
            CalibrationPolicyConfig policyConfig) {
        if (engineType != CalibrationEngineType.TRUST && engineType != CalibrationEngineType.FRAUD) {
            return List.of(CalibrationMetricValue.notApplicable(
                    CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND,
                    "band calibration applies to trust and fraud engines only"));
        }
        List<CalibrationMetricValue> metrics = new ArrayList<>();
        for (Map.Entry<String, CalibrationCohortTally.BandCount> entry : tally.bands().entrySet()) {
            CalibrationCohortTally.BandCount count = entry.getValue();
            Optional<String> band = Optional.of("band=" + entry.getKey());
            metrics.add(count.total() < policyConfig.bandCalibrationMinimumObservations()
                    ? CalibrationMetricValue.insufficientData(
                            CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND, count.positive(), count.total(), band)
                    : CalibrationMetricValue.ratio(
                            CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND, count.positive(), count.total(), band));
        }
        if (metrics.isEmpty()) {
            metrics.add(CalibrationMetricValue.notApplicable(
                    CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND,
                    "no band-labeled observations"));
        }
        return metrics;
    }

    private static CalibrationMetricValue driftStatusMetric(
            Optional<String> baselinePolicyVersion,
            Optional<String> candidatePolicyVersion,
            CalibrationReportStatus reportStatus) {
        if (reportStatus != CalibrationReportStatus.GENERATED) {
            return CalibrationMetricValue.insufficientData(CalibrationMetricType.DRIFT_STATUS, 0L, 0L);
        }
        if (baselinePolicyVersion.isEmpty() || candidatePolicyVersion.isEmpty()) {
            return CalibrationMetricValue.notApplicable(
                    CalibrationMetricType.DRIFT_STATUS, "baseline and candidate policy versions required");
        }
        if (baselinePolicyVersion.get().equals(candidatePolicyVersion.get())) {
            return CalibrationMetricValue.ratio(
                    CalibrationMetricType.DRIFT_STATUS,
                    0L,
                    1L,
                    Optional.of("stable"));
        }
        return CalibrationMetricValue.ratio(
                CalibrationMetricType.DRIFT_STATUS,
                1L,
                1L,
                Optional.of("candidate_differs"));
    }
}
