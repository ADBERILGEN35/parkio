package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.calibration.CalibrationCandidate;
import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.application.calibration.FraudLedgerCalibrationCandidate;
import com.parkio.parking.application.calibration.TrustOutcomeCalibrationPair;
import com.parkio.parking.application.port.CalibrationObservationPort;
import com.parkio.parking.application.port.CalibrationReadinessPort;
import com.parkio.parking.application.port.CalibrationReportPort;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.calibration.CalibrationMetricType;
import com.parkio.parking.calibration.CalibrationObservation;
import com.parkio.parking.calibration.CalibrationReadinessAssessment;
import com.parkio.parking.calibration.CalibrationReadinessReason;
import com.parkio.parking.calibration.CalibrationReport;
import com.parkio.parking.calibration.CalibrationReportStatus;
import com.parkio.parking.calibration.CalibrationWindow;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;

class ContinuousCalibrationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-07-28T11:00:00Z");
    private static final Instant DAY = Instant.parse("2026-07-26T00:00:00Z");

    private final RecordingObservationPort observations = new RecordingObservationPort();
    private final RecordingReportPort reports = new RecordingReportPort();
    private final RecordingReadinessPort readiness = new RecordingReadinessPort();
    private Instant evaluatedFrom;

    @Test
    void trustPairProducesAnObservation() {
        assertThat(service().observe(trustPair("ESTABLISHED", "CONFIRMED_CORRECT"))).isTrue();

        assertThat(observations.stored).singleElement().satisfies(observation -> {
            assertThat(observation.engineType()).isEqualTo(CalibrationEngineType.TRUST);
            assertThat(observation.prediction().predictedBand()).isEqualTo("ESTABLISHED");
        });
    }

    @Test
    void anEvaluationIsObservedOnce() {
        TrustOutcomeCalibrationPair pair = trustPair("ESTABLISHED", "CONFIRMED_CORRECT");

        assertThat(service().observe(pair)).isTrue();
        assertThat(service().observe(pair)).isFalse();
        assertThat(observations.stored).hasSize(1);
    }

    @Test
    void fraudCandidateProducesAnObservation() {
        assertThat(service().observe(fraudCandidate("HIGH", "REVIEW_CANDIDATE"))).isTrue();

        assertThat(observations.stored).singleElement()
                .extracting(CalibrationObservation::engineType).isEqualTo(CalibrationEngineType.FRAUD);
    }

    /** A v2 ledger row is copied with the versions it was written with, not with those of v1. */
    @Test
    void observationsCarryTheVersionsOfTheirLedgerRow() {
        service().observe(trustPair("ESTABLISHED", "CONFIRMED_CORRECT"));
        service().observe(fraudCandidate("HIGH", "REVIEW_CANDIDATE"));

        assertThat(observations.stored.get(0).prediction()).satisfies(prediction -> {
            assertThat(prediction.policyVersion()).isEqualTo("trust-policy-v2");
            assertThat(prediction.schemaVersion()).isEqualTo("trust-schema-of-the-row");
            assertThat(prediction.mappingVersion()).isEqualTo("trust-attribution-v2");
        });
        assertThat(observations.stored.get(1).prediction()).satisfies(prediction -> {
            assertThat(prediction.policyVersion()).isEqualTo("fraud-policy-v1");
            assertThat(prediction.schemaVersion()).isEqualTo("fraud-schema-of-the-row");
            assertThat(prediction.mappingVersion()).isEqualTo("fraud-mapping-of-the-row");
            assertThat(prediction.aggregationVersion()).isEqualTo("fraud-aggregation-v2");
        });
    }

    /** With the label or the band in the key, every report would hold one label class or one prediction. */
    @Test
    void theCohortNamesNeitherTheLabelNorTheBand() {
        service().observe(trustPair("ESTABLISHED", "CONFIRMED_CORRECT"));
        service().observe(trustPair("LOW_CONFIDENCE", "CONFIRMED_INCORRECT"));

        assertThat(observations.stored).extracting(CalibrationObservation::cohortKey)
                .containsOnly("TRUST|trust-policy-v2|*|*|MEDIUM_TERM");
    }

    @Test
    void aRowThisBuildCannotReadFailsInsteadOfBeingGuessed() {
        assertThatThrownBy(() -> service().observe(trustPair(null, "CONFIRMED_CORRECT")))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> service().observe(fraudCandidate("ADDED_BY_A_NEWER_BUILD", "NO_ACTION")))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service().observe(fraudCandidate("HIGH", "ADDED_BY_A_NEWER_BUILD")))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(observations.stored).isEmpty();
    }

    /** An older copy would be deleted by the retention job and made again at the next run. */
    @Test
    void evaluationsOlderThanTheRetentionAreNotAskedFor() {
        service().findCandidates(CalibrationEngineType.TRUST, 50);

        assertThat(evaluatedFrom).isEqualTo(NOW.minus(Duration.ofDays(180)));
    }

    @Test
    void onlyWholeSettledDaysInsideTheRetentionAreReported() {
        service().findDueWindow(CalibrationEngineType.TRUST);

        assertThat(reports.firstDay).isEqualTo(Instant.parse("2026-01-30T00:00:00Z"));
        assertThat(reports.lastDay).isEqualTo(Instant.parse("2026-07-27T00:00:00Z"));
        assertThat(reports.settledBefore).isEqualTo(NOW.minus(Duration.ofHours(24)));
    }

    /** 40 percent of the trusted reporter's spots were wrong, whatever batches they were copied in. */
    @Test
    void theReportOfADayMeasuresAllItsObservations() {
        for (int i = 0; i < 6; i++) {
            service().observe(trustPair("HIGH_CONFIDENCE", "CONFIRMED_CORRECT"));
        }
        for (int i = 0; i < 4; i++) {
            service().observe(trustPair("HIGH_CONFIDENCE", "CONFIRMED_INCORRECT"));
        }

        Optional<UUID> reportId = service().report(due());

        assertThat(reports.stored).singleElement().satisfies(report -> {
            assertThat(reportId).contains(report.reportId());
            assertThat(report.observationCount()).isEqualTo(10);
            assertThat(report.window()).isEqualTo(new CalibrationWindow(DAY, DAY.plus(Duration.ofDays(1))));
            assertThat(report.metric(CalibrationMetricType.PRECISION).orElseThrow().ratioBasisPoints()).hasValue(6_000);
            assertThat(report.metric(CalibrationMetricType.REPLAY_MATCH_RATE).orElseThrow().ratioBasisPoints())
                    .hasValue(10_000);
        });
        assertThat(readiness.stored).singleElement()
                .extracting(CalibrationReadinessAssessment::reportId).isEqualTo(reportId.orElseThrow());
    }

    /** The replay reads the stored observations again, so a change between the two reads is seen. */
    @Test
    void theReportSaysWhenItsReplayDiffers() {
        for (int i = 0; i < 12; i++) {
            service().observe(trustPair("HIGH_CONFIDENCE", "CONFIRMED_CORRECT"));
        }
        observations.afterRead = () -> observations.stored.removeLast();

        service().report(due());

        assertThat(reports.stored).singleElement()
                .extracting(report -> report.metric(CalibrationMetricType.REPLAY_MATCH_RATE)
                        .orElseThrow().ratioBasisPoints().orElseThrow())
                .satisfies(rate -> assertThat(rate).isLessThan(9_900));
        assertThat(readiness.stored).singleElement()
                .extracting(CalibrationReadinessAssessment::reasons).asList()
                .contains(CalibrationReadinessReason.REPLAY_MISMATCH);
    }

    @Test
    void aWindowReportedByAnotherRunIsNotAssessedAgain() {
        service().observe(trustPair("HIGH_CONFIDENCE", "CONFIRMED_CORRECT"));

        assertThat(service().report(due())).isPresent();
        assertThat(service().report(due())).isEmpty();
        assertThat(reports.stored).hasSize(1);
        assertThat(readiness.stored).hasSize(1);
    }

    @Test
    void aWindowEmptiedByAnErasureHasNoReport() {
        assertThat(service().report(due())).isEmpty();
        assertThat(reports.stored).isEmpty();
    }

    @Test
    void aWindowThatCannotBeReportedIsMarkedFailed() {
        service().reportFailed(due());

        assertThat(reports.stored).singleElement()
                .extracting(CalibrationReport::reportStatus).isEqualTo(CalibrationReportStatus.FAILED);
        assertThat(readiness.stored).singleElement()
                .extracting(CalibrationReadinessAssessment::reasons).asList()
                .containsExactly(CalibrationReadinessReason.REPORT_NOT_GENERATED);
    }

    private ContinuousCalibrationApplicationService service() {
        return new ContinuousCalibrationApplicationService(
                observations,
                reports,
                readiness,
                (from, limit) -> {
                    evaluatedFrom = from;
                    return List.of();
                },
                (from, limit) -> List.of(),
                ContinuousCalibrationObserverPort.noop(),
                Clock.fixed(NOW, ZoneOffset.UTC),
                Duration.ofDays(180));
    }

    private static DueCalibrationWindow due() {
        return new DueCalibrationWindow(
                CalibrationCohortKey.parse("TRUST|trust-policy-v2|*|*|MEDIUM_TERM"),
                new CalibrationWindow(DAY, DAY.plus(Duration.ofDays(1))));
    }

    static TrustOutcomeCalibrationPair trustPair(String levelBefore, String outcomeClassification) {
        Instant evaluatedAt = DAY.plus(Duration.ofHours(10));
        return new TrustOutcomeCalibrationPair(
                UUID.randomUUID(),
                UUID.randomUUID(),
                UUID.randomUUID(),
                "trust-policy-v2",
                "trust-schema-of-the-row",
                "trust-attribution-v2",
                Optional.ofNullable(levelBefore),
                outcomeClassification,
                "DIRECT",
                evaluatedAt,
                evaluatedAt);
    }

    private static CalibrationCandidate fraudCandidate(String riskBand, String disposition) {
        return new FraudLedgerCalibrationCandidate(
                UUID.randomUUID(),
                UUID.randomUUID(),
                UUID.randomUUID(),
                "fraud-policy-v1",
                "fraud-schema-of-the-row",
                "fraud-mapping-of-the-row",
                "fraud-aggregation-v2",
                riskBand,
                disposition,
                DAY.plus(Duration.ofHours(10)));
    }

    private static final class RecordingObservationPort implements CalibrationObservationPort {

        private final List<CalibrationObservation> stored = new ArrayList<>();
        private Runnable afterRead = () -> { };

        @Override
        public boolean append(CalibrationObservation observation) {
            if (findByObservationId(observation.observationId()).isPresent()) {
                return false;
            }
            return stored.add(observation);
        }

        @Override
        public Optional<CalibrationObservation> findByObservationId(UUID observationId) {
            return stored.stream()
                    .filter(observation -> observation.observationId().equals(observationId))
                    .findFirst();
        }

        @Override
        public void forEachInWindow(
                CalibrationCohortKey cohort, CalibrationWindow window, Consumer<CalibrationObservation> consumer) {
            stored.stream()
                    .filter(observation -> observation.cohortKey().equals(cohort.canonicalKey()))
                    .filter(observation -> !observation.predictedAt().isBefore(window.start()))
                    .filter(observation -> observation.predictedAt().isBefore(window.end()))
                    .forEach(consumer);
            afterRead.run();
        }
    }

    private static final class RecordingReportPort implements CalibrationReportPort {

        private final List<CalibrationReport> stored = new ArrayList<>();
        private Instant firstDay;
        private Instant lastDay;
        private Instant settledBefore;

        @Override
        public boolean append(CalibrationReport report) {
            if (findByReportId(report.reportId()).isPresent()) {
                return false;
            }
            return stored.add(report);
        }

        @Override
        public Optional<CalibrationReport> findByReportId(UUID reportId) {
            return stored.stream().filter(report -> report.reportId().equals(reportId)).findFirst();
        }

        @Override
        public Optional<CalibrationReport> findLatestByEngineAndPolicy(
                CalibrationEngineType engineType, String policyVersion) {
            return Optional.empty();
        }

        @Override
        public Optional<DueCalibrationWindow> findDueWindow(
                CalibrationEngineType engineType, String calibrationPolicyVersion,
                Instant firstDay, Instant lastDay, Instant settledBefore) {
            this.firstDay = firstDay;
            this.lastDay = lastDay;
            this.settledBefore = settledBefore;
            return Optional.empty();
        }
    }

    private static final class RecordingReadinessPort implements CalibrationReadinessPort {

        private final List<CalibrationReadinessAssessment> stored = new ArrayList<>();

        @Override
        public void append(CalibrationReadinessAssessment assessment) {
            stored.add(assessment);
        }

        @Override
        public Optional<CalibrationReadinessAssessment> findByAssessmentId(UUID assessmentId) {
            return Optional.empty();
        }
    }
}
