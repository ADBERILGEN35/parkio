package com.parkio.parking.application;

import com.parkio.parking.application.calibration.CalibrationCandidate;
import com.parkio.parking.application.calibration.DueCalibrationWindow;
import com.parkio.parking.application.calibration.FraudLedgerCalibrationCandidate;
import com.parkio.parking.application.calibration.TrustOutcomeCalibrationPair;
import com.parkio.parking.application.port.CalibrationObservationPort;
import com.parkio.parking.application.port.CalibrationReadinessPort;
import com.parkio.parking.application.port.CalibrationReportPort;
import com.parkio.parking.application.port.ContinuousCalibrationObserverPort;
import com.parkio.parking.application.port.FraudLedgerCalibrationReadPort;
import com.parkio.parking.application.port.TrustOutcomeCalibrationReadPort;
import com.parkio.parking.calibration.CalibrationAttributionQuality;
import com.parkio.parking.calibration.CalibrationCohortKey;
import com.parkio.parking.calibration.CalibrationCohortTally;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.calibration.CalibrationLabel;
import com.parkio.parking.calibration.CalibrationLabelCategory;
import com.parkio.parking.calibration.CalibrationLabelFinality;
import com.parkio.parking.calibration.CalibrationLabelQuality;
import com.parkio.parking.calibration.CalibrationLabelSource;
import com.parkio.parking.calibration.CalibrationMappingVersion;
import com.parkio.parking.calibration.CalibrationObservation;
import com.parkio.parking.calibration.CalibrationObservationHorizon;
import com.parkio.parking.calibration.CalibrationPolicyConfig;
import com.parkio.parking.calibration.CalibrationPrediction;
import com.parkio.parking.calibration.CalibrationReadinessAssessment;
import com.parkio.parking.calibration.CalibrationReadinessAssessor;
import com.parkio.parking.calibration.CalibrationReplayComparison;
import com.parkio.parking.calibration.CalibrationReplayer;
import com.parkio.parking.calibration.CalibrationReport;
import com.parkio.parking.calibration.CalibrationReportGenerator;
import com.parkio.parking.calibration.CalibrationReportStatus;
import com.parkio.parking.calibration.CalibrationSnapshot;
import com.parkio.parking.calibration.CalibrationSnapshotSchemaVersion;
import com.parkio.parking.fraud.FraudDisposition;
import com.parkio.parking.fraud.FraudRiskBand;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

/**
 * Copies trust and fraud evaluations into calibration observations and reports on them. Each public call is
 * one unit of work for {@link ContinuousCalibrationRowProcessor}, which puts it in a transaction.
 *
 * <p>A report covers one UTC day of one cohort, whatever batches its observations were copied in. A day is
 * reported once, {@link #SETTLE_TIME} after its last observation was stored, so the copies that run behind
 * are in it.
 */
@Service
public class ContinuousCalibrationApplicationService {

    static final Duration SETTLE_TIME = Duration.ofHours(24);

    private static final Duration WINDOW_LENGTH = Duration.ofDays(1);
    private static final String TRUST_AGGREGATION_VERSION = "trust-aggregation-none-v1";
    private static final int FULL_COMPLETENESS_BASIS_POINTS = CalibrationPolicyConfig.BASIS_POINTS;

    private final CalibrationObservationPort observationPort;
    private final CalibrationReportPort reportPort;
    private final CalibrationReadinessPort readinessPort;
    private final TrustOutcomeCalibrationReadPort trustPairs;
    private final FraudLedgerCalibrationReadPort fraudCandidates;
    private final ContinuousCalibrationObserverPort observer;
    private final Clock clock;
    private final Duration retention;
    private final CalibrationPolicyConfig policyConfig = CalibrationPolicyConfig.referenceV1();

    /**
     * @param retention how long the retention job keeps the calibration tables. Older evaluations are not
     *                  copied: the copy would be deleted, and made again at the next run.
     */
    public ContinuousCalibrationApplicationService(
            CalibrationObservationPort observationPort,
            CalibrationReportPort reportPort,
            CalibrationReadinessPort readinessPort,
            TrustOutcomeCalibrationReadPort trustPairs,
            FraudLedgerCalibrationReadPort fraudCandidates,
            ContinuousCalibrationObserverPort observer,
            Clock clock,
            @Value("${parkio.lifecycle.calibration-retention.retention:P180D}") Duration retention) {
        this.observationPort = Objects.requireNonNull(observationPort, "observationPort");
        this.reportPort = Objects.requireNonNull(reportPort, "reportPort");
        this.readinessPort = Objects.requireNonNull(readinessPort, "readinessPort");
        this.trustPairs = Objects.requireNonNull(trustPairs, "trustPairs");
        this.fraudCandidates = Objects.requireNonNull(fraudCandidates, "fraudCandidates");
        this.observer = Objects.requireNonNull(observer, "observer");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.retention = Objects.requireNonNull(retention, "retention");
    }

    /** The oldest evaluations of the engine without an observation, up to {@code limit}. */
    public List<? extends CalibrationCandidate> findCandidates(CalibrationEngineType engineType, int limit) {
        Instant evaluatedFrom = clock.instant().minus(retention);
        return switch (engineType) {
            case TRUST -> trustPairs.findUnobservedTrustOutcomePairs(evaluatedFrom, limit);
            case FRAUD -> fraudCandidates.findUnobservedFraudEvaluations(evaluatedFrom, limit);
            default -> throw new IllegalArgumentException("No calibration source for " + engineType);
        };
    }

    /** @return false when the evaluation already has its observation */
    public boolean observe(CalibrationCandidate candidate) {
        return observationPort.append(switch (candidate) {
            case TrustOutcomeCalibrationPair pair -> buildTrustObservation(pair);
            case FraudLedgerCalibrationCandidate fraud -> buildFraudObservation(fraud);
        });
    }

    /** The oldest day of one of the engine's cohorts that is over, settled and without a report. */
    public Optional<DueCalibrationWindow> findDueWindow(CalibrationEngineType engineType) {
        Instant now = clock.instant();
        // The first day that lies wholly inside the retention: an older one may have lost observations.
        Instant firstDay = now.minus(retention).truncatedTo(ChronoUnit.DAYS).plus(WINDOW_LENGTH);
        Instant lastDay = now.truncatedTo(ChronoUnit.DAYS).minus(WINDOW_LENGTH);
        if (lastDay.isBefore(firstDay)) {
            return Optional.empty();
        }
        return reportPort.findDueWindow(
                engineType, policyConfig.policyVersion(), firstDay, lastDay, now.minus(SETTLE_TIME));
    }

    /**
     * Stores the window's report, with the result of a replay from the stored observations, and its
     * readiness assessment.
     *
     * @return empty when there is nothing to store: another run reported the window first, or its
     *         observations are gone (an account erasure)
     */
    public Optional<UUID> report(DueCalibrationWindow due) {
        long started = System.nanoTime();
        CalibrationEngineType engineType = due.cohort().engineType();
        CalibrationCohortTally tally = tally(due);
        if (tally.observations() == 0) {
            return Optional.empty();
        }
        CalibrationReport generated = CalibrationReportGenerator.generate(
                reportId(due),
                engineType,
                Optional.of(due.cohort().policyVersion()),
                Optional.empty(),
                policyConfig,
                due.window(),
                due.cohort(),
                tally,
                tally.sourceWatermark().orElseThrow(),
                clock.instant());
        CalibrationReplayComparison replay = replay(due, generated);
        CalibrationReport report = CalibrationReportGenerator.withReplay(generated, replay);
        if (!reportPort.append(report)) {
            observer.recordReportDuplicate(engineType);
            return Optional.empty();
        }
        observer.recordReportGenerated(report, Duration.ofNanos(System.nanoTime() - started));
        assess(report);
        return Optional.of(report.reportId());
    }

    /**
     * Stores a report without figures for a window whose observations cannot be turned into one, so the
     * windows after it are reported.
     */
    public void reportFailed(DueCalibrationWindow due) {
        Instant now = clock.instant();
        CalibrationReport report = new CalibrationReport(
                reportId(due),
                due.cohort().engineType(),
                Optional.of(due.cohort().policyVersion()),
                Optional.empty(),
                policyConfig.policyVersion(),
                due.window(),
                due.cohort(),
                0,
                0,
                List.of(),
                CalibrationReportStatus.FAILED,
                due.window().end(),
                now);
        if (reportPort.append(report)) {
            observer.recordReportGenerated(report, Duration.ZERO);
            assess(report);
        }
    }

    private CalibrationCohortTally tally(DueCalibrationWindow due) {
        CalibrationCohortTally tally = new CalibrationCohortTally();
        observationPort.forEachInWindow(due.cohort(), due.window(), tally::add);
        return tally;
    }

    /** Reads the stored observations a second time and builds the report again from them. */
    private CalibrationReplayComparison replay(DueCalibrationWindow due, CalibrationReport report) {
        CalibrationEngineType engineType = due.cohort().engineType();
        try {
            CalibrationReplayComparison comparison = CalibrationReplayer.replayAndCompare(
                    new CalibrationSnapshot(
                            CalibrationSnapshotSchemaVersion.V1,
                            CalibrationMappingVersion.V1,
                            policyConfig,
                            report,
                            tally(due)),
                    clock.instant());
            if (comparison.identical()) {
                observer.recordReplaySuccess(comparison);
            } else {
                observer.recordReplayMismatch(comparison);
            }
            return comparison;
        } catch (RuntimeException ex) {
            observer.recordReplayFailure(engineType);
            throw ex;
        }
    }

    private void assess(CalibrationReport report) {
        CalibrationReadinessAssessment assessment = CalibrationReadinessAssessor.assess(
                deterministicId("calibration-readiness-v1|" + report.reportId()),
                report,
                policyConfig,
                shadowOperationalFlags(),
                clock.instant());
        readinessPort.append(assessment);
        observer.recordReadinessAssessed(assessment);
    }

    private CalibrationObservation buildTrustObservation(TrustOutcomeCalibrationPair pair) {
        String levelBefore = pair.trustLevelBefore().orElseThrow(() ->
                new IllegalStateException("The trust snapshot before the outcome cannot be read"));
        CalibrationAttributionQuality attributionQuality = mapAttributionQuality(pair.attributionQuality());
        CalibrationPrediction prediction = new CalibrationPrediction(
                CalibrationEngineType.TRUST,
                pair.trustPolicyVersion(),
                pair.snapshotSchemaVersion(),
                pair.attributionMappingVersion(),
                TRUST_AGGREGATION_VERSION,
                levelBefore,
                trustPredictedCategory(levelBefore),
                pair.evaluationId());
        return observation(
                pair, prediction, trustLabel(pair, attributionQuality), attributionQuality,
                CalibrationObservationHorizon.MEDIUM_TERM);
    }

    private CalibrationObservation buildFraudObservation(FraudLedgerCalibrationCandidate candidate) {
        CalibrationPrediction prediction = new CalibrationPrediction(
                CalibrationEngineType.FRAUD,
                candidate.fraudPolicyVersion(),
                candidate.schemaVersion(),
                candidate.mappingVersion(),
                candidate.aggregationVersion(),
                candidate.riskBand(),
                fraudPredictedCategory(FraudRiskBand.valueOf(candidate.riskBand())),
                candidate.evaluationId());
        return observation(
                candidate, prediction, fraudLabel(candidate), CalibrationAttributionQuality.DIRECT,
                CalibrationObservationHorizon.SHORT_TERM);
    }

    private CalibrationObservation observation(
            CalibrationCandidate candidate,
            CalibrationPrediction prediction,
            CalibrationLabel label,
            CalibrationAttributionQuality attributionQuality,
            CalibrationObservationHorizon horizon) {
        return new CalibrationObservation(
                deterministicId("calibration-observation-v1|" + candidate.engineType().name()
                        + '|' + candidate.evaluationId() + '|' + candidate.sourceOutcomeId()),
                candidate.engineType(),
                prediction,
                label,
                horizon,
                CalibrationCohortKey.allBands(candidate.engineType(), prediction.policyVersion(), horizon).canonicalKey(),
                attributionQuality,
                FULL_COMPLETENESS_BASIS_POINTS,
                candidate.evaluatedAt(),
                label.labeledAt(),
                clock.instant());
    }

    private static CalibrationLabel trustLabel(
            TrustOutcomeCalibrationPair pair, CalibrationAttributionQuality attributionQuality) {
        CalibrationLabelCategory category = trustLabelCategory(pair.outcomeClassification(), attributionQuality);
        CalibrationLabelQuality quality = labelQuality(category, attributionQuality);
        CalibrationLabelFinality finality = category == CalibrationLabelCategory.NEUTRAL
                || category == CalibrationLabelCategory.UNKNOWN
                        ? CalibrationLabelFinality.PROVISIONAL
                        : CalibrationLabelFinality.FINAL;
        return new CalibrationLabel(
                category,
                CalibrationLabelSource.OUTCOME_HISTORY,
                quality,
                finality,
                pair.sourceOutcomeId(),
                pair.labeledAt());
    }

    private static CalibrationLabel fraudLabel(FraudLedgerCalibrationCandidate candidate) {
        if (isReviewedFraudDisposition(FraudDisposition.valueOf(candidate.disposition()))) {
            return new CalibrationLabel(
                    CalibrationLabelCategory.NOT_APPLICABLE,
                    CalibrationLabelSource.OPERATIONAL_METRIC,
                    CalibrationLabelQuality.NONE,
                    CalibrationLabelFinality.FINAL,
                    candidate.sourceOutcomeId(),
                    candidate.evaluatedAt());
        }
        return new CalibrationLabel(
                CalibrationLabelCategory.NEUTRAL,
                CalibrationLabelSource.OUTCOME_HISTORY,
                CalibrationLabelQuality.PARTIAL,
                CalibrationLabelFinality.PROVISIONAL,
                candidate.sourceOutcomeId(),
                candidate.evaluatedAt());
    }

    private static CalibrationLabelCategory trustLabelCategory(
            String outcomeClassification, CalibrationAttributionQuality attributionQuality) {
        return switch (outcomeClassification) {
            case "CONFIRMED_CORRECT", "LIKELY_CORRECT" -> CalibrationLabelCategory.POSITIVE;
            case "CONFIRMED_INCORRECT" -> attributionQuality == CalibrationAttributionQuality.DIRECT
                    ? CalibrationLabelCategory.NEGATIVE
                    : CalibrationLabelCategory.NEUTRAL;
            case "UNKNOWN", "EXPIRED_WITHOUT_EVIDENCE" -> CalibrationLabelCategory.NEUTRAL;
            case "LIKELY_INCORRECT" -> CalibrationLabelCategory.NEUTRAL;
            default -> CalibrationLabelCategory.UNKNOWN;
        };
    }

    private static CalibrationLabelQuality labelQuality(
            CalibrationLabelCategory category, CalibrationAttributionQuality attributionQuality) {
        if (category == CalibrationLabelCategory.NOT_APPLICABLE) {
            return CalibrationLabelQuality.NONE;
        }
        return switch (attributionQuality) {
            case DIRECT -> CalibrationLabelQuality.DIRECT;
            case STRONG -> CalibrationLabelQuality.STRONG;
            case PARTIAL -> CalibrationLabelQuality.PARTIAL;
            case AMBIGUOUS -> CalibrationLabelQuality.AMBIGUOUS;
            case NONE -> CalibrationLabelQuality.NONE;
        };
    }

    private static CalibrationAttributionQuality mapAttributionQuality(String attributionQuality) {
        try {
            return CalibrationAttributionQuality.valueOf(attributionQuality);
        } catch (IllegalArgumentException ex) {
            return CalibrationAttributionQuality.AMBIGUOUS;
        }
    }

    private static boolean isReviewedFraudDisposition(FraudDisposition disposition) {
        return disposition == FraudDisposition.REVIEW_CANDIDATE
                || disposition == FraudDisposition.ELEVATED_RISK;
    }

    private static String trustPredictedCategory(String trustLevelBand) {
        return switch (trustLevelBand) {
            case "HIGH_CONFIDENCE", "ESTABLISHED" -> "POSITIVE";
            case "LOW_CONFIDENCE" -> "NEGATIVE";
            default -> "NEUTRAL";
        };
    }

    private static String fraudPredictedCategory(FraudRiskBand riskBand) {
        return switch (riskBand) {
            case CRITICAL, HIGH -> "CRITICAL";
            case ELEVATED -> "ELEVATED";
            case LOW -> "LOW";
            case MINIMAL -> "NEUTRAL";
        };
    }

    private static CalibrationReadinessAssessor.OperationalFlags shadowOperationalFlags() {
        return new CalibrationReadinessAssessor.OperationalFlags(
                false, false, false, false, false);
    }

    private UUID reportId(DueCalibrationWindow due) {
        return deterministicId("calibration-report-v2|" + due.cohort().canonicalKey()
                + '|' + due.window().end() + '|' + policyConfig.policyVersion());
    }

    private static UUID deterministicId(String material) {
        return UUID.nameUUIDFromBytes(material.getBytes(StandardCharsets.UTF_8));
    }
}
