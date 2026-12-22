package com.parkio.parking.calibration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class CalibrationReportGeneratorTest {

    private static final Instant WINDOW_START = Instant.parse("2026-07-28T09:00:00Z");
    private static final Instant WINDOW_END = Instant.parse("2026-07-28T11:00:00Z");
    private static final Instant GENERATED_AT = Instant.parse("2026-07-28T11:30:00Z");
    private static final Instant SOURCE_WATERMARK = Instant.parse("2026-07-28T10:30:00Z");
    private static final String POLICY_VERSION = "trust-policy-v1";
    private static final CalibrationCohortKey COHORT = new CalibrationCohortKey(
            CalibrationEngineType.TRUST,
            POLICY_VERSION,
            "ESTABLISHED",
            Optional.empty(),
            CalibrationObservationHorizon.MEDIUM_TERM);

    @Test
    void unknownLabelsExcludedFromPrecisionDenominator() {
        CalibrationPolicyConfig policy = testPolicy(3, 1);
        List<CalibrationObservation> observations = List.of(
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED"),
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.UNKNOWN, "POSITIVE", "ESTABLISHED"),
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.UNKNOWN, "POSITIVE", "ESTABLISHED"));

        CalibrationReport report = generate(policy, CalibrationEngineType.TRUST, observations);

        CalibrationMetricValue precision = report.metric(CalibrationMetricType.PRECISION).orElseThrow();
        assertThat(precision.applicability()).isEqualTo(CalibrationMetricApplicability.APPLICABLE);
        assertThat(precision.numerator()).isEqualTo(1L);
        assertThat(precision.denominator()).isEqualTo(1L);
    }

    @Test
    void insufficientDataWhenBelowMinimumObservations() {
        CalibrationPolicyConfig policy = CalibrationPolicyConfig.referenceV1();
        List<CalibrationObservation> observations = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            observations.add(observation(
                    CalibrationEngineType.TRUST,
                    CalibrationLabelCategory.POSITIVE,
                    "POSITIVE",
                    "ESTABLISHED"));
        }

        CalibrationReport report = generate(policy, CalibrationEngineType.TRUST, observations);

        assertThat(report.reportStatus()).isEqualTo(CalibrationReportStatus.INSUFFICIENT_DATA);
        assertThat(report.metric(CalibrationMetricType.PRECISION).orElseThrow().applicability())
                .isEqualTo(CalibrationMetricApplicability.INSUFFICIENT_DATA);
    }

    @Test
    void notApplicablePrecisionForFraudWithAllNotApplicableLabels() {
        CalibrationPolicyConfig policy = testPolicy(3, 1);
        List<CalibrationObservation> observations = List.of(
                observation(
                        CalibrationEngineType.FRAUD,
                        CalibrationLabelCategory.NOT_APPLICABLE,
                        "CRITICAL",
                        "HIGH"),
                observation(
                        CalibrationEngineType.FRAUD,
                        CalibrationLabelCategory.NOT_APPLICABLE,
                        "ELEVATED",
                        "ELEVATED"),
                observation(
                        CalibrationEngineType.FRAUD,
                        CalibrationLabelCategory.NOT_APPLICABLE,
                        "LOW",
                        "LOW"));

        CalibrationReport report = generate(policy, CalibrationEngineType.FRAUD, observations);

        CalibrationMetricValue precision = report.metric(CalibrationMetricType.PRECISION).orElseThrow();
        assertThat(precision.applicability()).isEqualTo(CalibrationMetricApplicability.NOT_APPLICABLE);
    }

    @Test
    void sameInputsSameReport() {
        CalibrationPolicyConfig policy = testPolicy(3, 1);
        List<CalibrationObservation> observations = List.of(
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED"),
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.NEGATIVE, "NEGATIVE", "LOW_CONFIDENCE"),
                observation(CalibrationEngineType.TRUST, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED"));
        UUID reportId = UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");

        CalibrationReport first = CalibrationReportGenerator.generate(
                reportId,
                CalibrationEngineType.TRUST,
                Optional.of(POLICY_VERSION),
                Optional.empty(),
                policy,
                new CalibrationWindow(WINDOW_START, WINDOW_END),
                COHORT,
                tally(observations),
                SOURCE_WATERMARK,
                GENERATED_AT);
        CalibrationReport second = CalibrationReportGenerator.generate(
                reportId,
                CalibrationEngineType.TRUST,
                Optional.of(POLICY_VERSION),
                Optional.empty(),
                policy,
                new CalibrationWindow(WINDOW_START, WINDOW_END),
                COHORT,
                tally(observations),
                SOURCE_WATERMARK,
                GENERATED_AT);

        assertThat(second).isEqualTo(first);
    }

    /** Precision is measurable only when both label classes of a band are in one cohort. */
    @Test
    void mixedLabelsAtOneBandGiveTheirShareAsPrecision() {
        List<CalibrationObservation> observations = new ArrayList<>();
        addTimes(observations, 6, CalibrationLabelCategory.POSITIVE, "POSITIVE", "HIGH_CONFIDENCE");
        addTimes(observations, 4, CalibrationLabelCategory.NEGATIVE, "POSITIVE", "HIGH_CONFIDENCE");

        CalibrationReport report =
                generate(CalibrationPolicyConfig.referenceV1(), CalibrationEngineType.TRUST, observations);

        assertThat(basisPoints(report, CalibrationMetricType.PRECISION)).hasValue(6_000);
        assertThat(basisPoints(report, CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND)).hasValue(6_000);
    }

    @Test
    void recallAndSpecificityAreMeasuredAcrossTheBands() {
        List<CalibrationObservation> observations = new ArrayList<>();
        addTimes(observations, 6, CalibrationLabelCategory.POSITIVE, "POSITIVE", "HIGH_CONFIDENCE");
        addTimes(observations, 2, CalibrationLabelCategory.NEGATIVE, "POSITIVE", "HIGH_CONFIDENCE");
        addTimes(observations, 2, CalibrationLabelCategory.POSITIVE, "NEGATIVE", "LOW_CONFIDENCE");
        addTimes(observations, 6, CalibrationLabelCategory.NEGATIVE, "NEGATIVE", "LOW_CONFIDENCE");

        CalibrationReport report =
                generate(CalibrationPolicyConfig.referenceV1(), CalibrationEngineType.TRUST, observations);

        assertThat(basisPoints(report, CalibrationMetricType.PRECISION)).hasValue(7_500);
        assertThat(basisPoints(report, CalibrationMetricType.RECALL)).hasValue(7_500);
        assertThat(basisPoints(report, CalibrationMetricType.SPECIFICITY)).hasValue(7_500);
        assertThat(basisPoints(report, CalibrationMetricType.FALSE_POSITIVE_RATE)).hasValue(2_500);
    }

    /** A band with too few observations still says which band it is, and the order does not follow a hash. */
    @Test
    void everyBandIsNamedAndInOrder() {
        List<CalibrationObservation> observations = new ArrayList<>();
        addTimes(observations, 1, CalibrationLabelCategory.POSITIVE, "NEUTRAL", "PROVISIONAL");
        addTimes(observations, 7, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED");
        addTimes(observations, 5, CalibrationLabelCategory.NEGATIVE, "NEGATIVE", "LOW_CONFIDENCE");

        CalibrationReport report =
                generate(CalibrationPolicyConfig.referenceV1(), CalibrationEngineType.TRUST, observations);

        assertThat(report.metrics())
                .filteredOn(metric -> metric.type() == CalibrationMetricType.OBSERVED_POSITIVE_RATE_BY_BAND)
                .extracting(metric -> metric.notes().orElse("unnamed") + " " + metric.applicability()
                        + " " + metric.numerator() + "/" + metric.denominator())
                .containsExactly(
                        "band=ESTABLISHED APPLICABLE 7/7",
                        "band=LOW_CONFIDENCE APPLICABLE 0/5",
                        "band=PROVISIONAL INSUFFICIENT_DATA 1/1");
    }

    /** The replay rate is what the replay found, not the threshold it is compared with. */
    @Test
    void replayMatchRateIsTheResultOfTheReplay() {
        CalibrationPolicyConfig policy = CalibrationPolicyConfig.referenceV1();
        List<CalibrationObservation> observations = new ArrayList<>();
        addTimes(observations, 12, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED");
        CalibrationReport report = generate(policy, CalibrationEngineType.TRUST, observations);
        assertThat(basisPoints(report, CalibrationMetricType.REPLAY_MATCH_RATE)).isEmpty();

        CalibrationReport same = withReplay(policy, report, observations);
        CalibrationReport different = withReplay(policy, report, observations.subList(0, 11));

        assertThat(basisPoints(same, CalibrationMetricType.REPLAY_MATCH_RATE)).hasValue(10_000);
        assertThat(assess(policy, same)).containsExactly(CalibrationReadinessReason.ALL_CHECKS_PASSED);
        assertThat(basisPoints(different, CalibrationMetricType.REPLAY_MATCH_RATE).orElseThrow()).isLessThan(9_900);
        assertThat(assess(policy, different)).contains(CalibrationReadinessReason.REPLAY_MISMATCH);
    }

    @Test
    void replayComparesTheRateOfEveryBand() {
        CalibrationPolicyConfig policy = CalibrationPolicyConfig.referenceV1();
        List<CalibrationObservation> observations = new ArrayList<>();
        addTimes(observations, 6, CalibrationLabelCategory.POSITIVE, "POSITIVE", "ESTABLISHED");
        addTimes(observations, 6, CalibrationLabelCategory.POSITIVE, "POSITIVE", "HIGH_CONFIDENCE");
        List<CalibrationObservation> secondBandRenamed = new ArrayList<>(observations.subList(0, 6));
        addTimes(secondBandRenamed, 6, CalibrationLabelCategory.POSITIVE, "POSITIVE", "PROVISIONAL");
        CalibrationReport report = generate(policy, CalibrationEngineType.TRUST, observations);

        CalibrationReplayComparison comparison = CalibrationReplayer.replayAndCompare(
                snapshot(policy, report, secondBandRenamed), GENERATED_AT);

        assertThat(comparison.identical()).isFalse();
        assertThat(comparison.mismatches()).containsExactly("metric:OBSERVED_POSITIVE_RATE_BY_BAND");
    }

    @Test
    void cohortKeyReadsBackFromItsText() {
        CalibrationCohortKey cohort = CalibrationCohortKey.allBands(
                CalibrationEngineType.TRUST, POLICY_VERSION, CalibrationObservationHorizon.MEDIUM_TERM);

        assertThat(cohort.canonicalKey()).isEqualTo("TRUST|trust-policy-v1|*|*|MEDIUM_TERM");
        assertThat(CalibrationCohortKey.parse(cohort.canonicalKey())).isEqualTo(cohort);
        assertThatThrownBy(() -> CalibrationCohortKey.parse("TRUST|trust-policy-v1"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static CalibrationReport withReplay(
            CalibrationPolicyConfig policy, CalibrationReport report, List<CalibrationObservation> storedNow) {
        return CalibrationReportGenerator.withReplay(report,
                CalibrationReplayer.replayAndCompare(snapshot(policy, report, storedNow), GENERATED_AT));
    }

    private static CalibrationSnapshot snapshot(
            CalibrationPolicyConfig policy, CalibrationReport report, List<CalibrationObservation> storedNow) {
        return new CalibrationSnapshot(CalibrationSnapshotSchemaVersion.V1, CalibrationMappingVersion.V1,
                policy, report, tally(storedNow));
    }

    private static List<CalibrationReadinessReason> assess(CalibrationPolicyConfig policy, CalibrationReport report) {
        return CalibrationReadinessAssessor.assess(UUID.randomUUID(), report, policy,
                new CalibrationReadinessAssessor.OperationalFlags(true, true, true, false, true), GENERATED_AT)
                .reasons();
    }

    private static OptionalInt basisPoints(CalibrationReport report, CalibrationMetricType type) {
        return report.metric(type).orElseThrow().ratioBasisPoints();
    }

    private static void addTimes(List<CalibrationObservation> observations, int times,
                                 CalibrationLabelCategory label, String predictedCategory, String band) {
        for (int i = 0; i < times; i++) {
            observations.add(observation(CalibrationEngineType.TRUST, label, predictedCategory, band));
        }
    }

    private static CalibrationCohortTally tally(List<CalibrationObservation> observations) {
        CalibrationCohortTally tally = new CalibrationCohortTally();
        observations.forEach(tally::add);
        return tally;
    }

    private static CalibrationReport generate(
            CalibrationPolicyConfig policy,
            CalibrationEngineType engineType,
            List<CalibrationObservation> observations) {
        CalibrationCohortKey cohort = engineType == CalibrationEngineType.FRAUD
                ? new CalibrationCohortKey(
                        CalibrationEngineType.FRAUD,
                        "fraud-policy-v1",
                        "HIGH",
                        Optional.empty(),
                        CalibrationObservationHorizon.SHORT_TERM)
                : COHORT;
        return CalibrationReportGenerator.generate(
                UUID.randomUUID(),
                engineType,
                Optional.of(engineType == CalibrationEngineType.FRAUD ? "fraud-policy-v1" : POLICY_VERSION),
                Optional.empty(),
                policy,
                new CalibrationWindow(WINDOW_START, WINDOW_END),
                cohort,
                tally(observations),
                SOURCE_WATERMARK,
                GENERATED_AT);
    }

    private static CalibrationPolicyConfig testPolicy(int minimumObservations, int minimumLabeledObservations) {
        return new CalibrationPolicyConfig(
                CalibrationPolicyConfig.POLICY_VERSION,
                minimumObservations,
                minimumLabeledObservations,
                5_000,
                9_900,
                100,
                7_000,
                7_000,
                2);
    }

    private static CalibrationObservation observation(
            CalibrationEngineType engineType,
            CalibrationLabelCategory labelCategory,
            String predictedCategory,
            String predictedBand) {
        Instant predictedAt = Instant.parse("2026-07-28T10:00:00Z");
        UUID evaluationId = UUID.randomUUID();
        String policyVersion = engineType == CalibrationEngineType.FRAUD ? "fraud-policy-v1" : POLICY_VERSION;
        String cohortBand = engineType == CalibrationEngineType.FRAUD ? "HIGH" : predictedBand;
        CalibrationLabel label = new CalibrationLabel(
                labelCategory,
                labelCategory == CalibrationLabelCategory.NOT_APPLICABLE
                        ? CalibrationLabelSource.OPERATIONAL_METRIC
                        : CalibrationLabelSource.OUTCOME_HISTORY,
                labelCategory == CalibrationLabelCategory.NOT_APPLICABLE
                        ? CalibrationLabelQuality.NONE
                        : CalibrationLabelQuality.DIRECT,
                CalibrationLabelFinality.FINAL,
                UUID.randomUUID(),
                predictedAt);
        CalibrationObservationHorizon horizon = engineType == CalibrationEngineType.FRAUD
                ? CalibrationObservationHorizon.SHORT_TERM
                : CalibrationObservationHorizon.MEDIUM_TERM;
        CalibrationCohortKey cohortKey = new CalibrationCohortKey(
                engineType,
                policyVersion,
                cohortBand,
                Optional.empty(),
                horizon);
        CalibrationPrediction prediction = new CalibrationPrediction(
                engineType,
                policyVersion,
                "schema-v1",
                "mapping-v1",
                "aggregation-v1",
                predictedBand,
                predictedCategory,
                evaluationId);
        return new CalibrationObservation(
                UUID.randomUUID(),
                engineType,
                prediction,
                label,
                horizon,
                cohortKey.canonicalKey(),
                CalibrationAttributionQuality.DIRECT,
                CalibrationPolicyConfig.BASIS_POINTS,
                predictedAt,
                predictedAt,
                predictedAt);
    }
}
