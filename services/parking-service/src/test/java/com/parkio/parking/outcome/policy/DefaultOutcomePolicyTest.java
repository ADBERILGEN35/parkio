package com.parkio.parking.outcome.policy;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.ParkingSpotStatusHistory;
import com.parkio.parking.domain.VerificationResult;
import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeEvaluation;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.outcome.evaluation.OutcomeEvaluationContext;
import com.parkio.parking.outcome.evidence.OutcomeEvidence;
import com.parkio.parking.outcome.normalization.OutcomeHistoricalEvidenceFactory;
import com.parkio.parking.outcome.normalization.OutcomeSpotSnapshotData;
import com.parkio.parking.outcome.normalization.OutcomeVerificationSignalData;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class DefaultOutcomePolicyTest {

    private static final UUID SPOT_ID = UUID.fromString("55555555-5555-5555-5555-555555555555");
    private static final Instant CREATED = Instant.parse("2026-07-28T10:00:00Z");
    private static final Instant PUBLISHED = CREATED.plusSeconds(30);
    private static final Instant REJECTED_AT = PUBLISHED.plusSeconds(300);
    private static final Instant REPORTED_AT = PUBLISHED.plusSeconds(120);
    private static final Duration WINDOW = Duration.ofMinutes(10);

    private final DefaultOutcomePolicy policy = new DefaultOutcomePolicy();

    @Test
    void moderatorRejectionOutweighsEarlierAvailableVerifications() {
        OutcomeEvaluation evaluation =
                evaluate(rejectedAfterTwoAvailableVerifications(), OutcomePolicyConfig.POLICY_VERSION, REJECTED_AT);

        assertThat(evaluation.classification()).isEqualTo(OutcomeClassification.CONFIRMED_INCORRECT);
        assertThat(evaluation.primaryReason()).isEqualTo(OutcomeReason.MODERATOR_REJECTION);
        assertThat(evaluation.reasons()).containsExactly(OutcomeReason.MODERATOR_REJECTION);
        assertThat(evaluation.confidence().value()).isEqualTo(OutcomePolicyConfig.CONFIRMED_INCORRECT_CONFIDENCE);
    }

    @Test
    void oneIllegalOrRiskyReportIsAnUnconfirmedNegativeVerification() {
        OutcomeEvaluation evaluation =
                evaluate(oneIllegalOrRiskyReport(), OutcomePolicyConfig.POLICY_VERSION, REPORTED_AT);

        assertThat(evaluation.classification()).isEqualTo(OutcomeClassification.LIKELY_INCORRECT);
        assertThat(evaluation.primaryReason()).isEqualTo(OutcomeReason.NEGATIVE_VERIFICATION);
        assertThat(evaluation.reasons()).containsExactly(OutcomeReason.NEGATIVE_VERIFICATION);
        assertThat(evaluation.confidence().value()).isEqualTo(OutcomePolicyConfig.LIKELY_INCORRECT_CONFIDENCE);
    }

    @Test
    void filledReportAndIllegalOrRiskyReportNameBothReasons() {
        OutcomeEvidence evidence = evidence(
                List.of(published()),
                List.of(verification(VerificationResult.FILLED, PUBLISHED.plusSeconds(60)),
                        verification(VerificationResult.ILLEGAL_OR_RISKY, REPORTED_AT)));

        OutcomeEvaluation evaluation = evaluate(evidence, OutcomePolicyConfig.POLICY_VERSION, REPORTED_AT);

        assertThat(evaluation.classification()).isEqualTo(OutcomeClassification.LIKELY_INCORRECT);
        assertThat(evaluation.primaryReason()).isEqualTo(OutcomeReason.NEGATIVE_VERIFICATION);
        assertThat(evaluation.reasons()).containsExactlyInAnyOrder(
                OutcomeReason.COMMUNITY_FILLED_REPORTS, OutcomeReason.NEGATIVE_VERIFICATION);
    }

    @Test
    void twoFilledReportsStayConfirmedIncorrectForThatReason() {
        OutcomeEvidence evidence = evidence(
                List.of(published()),
                List.of(verification(VerificationResult.FILLED, PUBLISHED.plusSeconds(60)),
                        verification(VerificationResult.FILLED, REPORTED_AT)));

        OutcomeEvaluation evaluation = evaluate(evidence, OutcomePolicyConfig.POLICY_VERSION, REPORTED_AT);

        assertThat(evaluation.classification()).isEqualTo(OutcomeClassification.CONFIRMED_INCORRECT);
        assertThat(evaluation.primaryReason()).isEqualTo(OutcomeReason.COMMUNITY_FILLED_REPORTS);
    }

    /** Stored outcomes are immutable: one written with the first version must replay to what it says. */
    @Test
    void firstVersionKeepsTheRulesItsOutcomesWereWrittenWith() {
        OutcomeEvaluation rejected = evaluate(
                rejectedAfterTwoAvailableVerifications(), OutcomePolicyConfig.FIRST_POLICY_VERSION, REJECTED_AT);
        assertThat(rejected.classification()).isEqualTo(OutcomeClassification.CONFIRMED_CORRECT);
        assertThat(rejected.primaryReason()).isEqualTo(OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS);
        assertThat(rejected.policyVersion()).isEqualTo(OutcomePolicyConfig.FIRST_POLICY_VERSION);

        OutcomeEvaluation reported =
                evaluate(oneIllegalOrRiskyReport(), OutcomePolicyConfig.FIRST_POLICY_VERSION, REPORTED_AT);
        assertThat(reported.classification()).isEqualTo(OutcomeClassification.CONFIRMED_INCORRECT);
        assertThat(reported.primaryReason()).isEqualTo(OutcomeReason.COMMUNITY_FILLED_REPORTS);
        assertThat(reported.reasons()).containsExactly(OutcomeReason.NEGATIVE_VERIFICATION);
    }

    private OutcomeEvaluation evaluate(OutcomeEvidence evidence, OutcomePolicyVersion version, Instant at) {
        return policy.evaluate(evidence, new OutcomeEvaluationContext(at, version, WINDOW));
    }

    private static OutcomeEvidence rejectedAfterTwoAvailableVerifications() {
        return evidence(
                List.of(published(), history(ParkingSpotStatus.VERIFIED, ParkingSpotStatus.REJECTED,
                        "MODERATOR_REJECTED", REJECTED_AT)),
                List.of(verification(VerificationResult.AVAILABLE, PUBLISHED.plusSeconds(60)),
                        verification(VerificationResult.AVAILABLE, PUBLISHED.plusSeconds(120))));
    }

    private static OutcomeEvidence oneIllegalOrRiskyReport() {
        return evidence(
                List.of(published()),
                List.of(verification(VerificationResult.ILLEGAL_OR_RISKY, REPORTED_AT)));
    }

    private static OutcomeEvidence evidence(
            List<ParkingSpotStatusHistory> history, List<OutcomeVerificationSignalData> verifications) {
        return OutcomeHistoricalEvidenceFactory.create(
                new OutcomeSpotSnapshotData(SPOT_ID, CREATED), WINDOW, history, verifications);
    }

    private static ParkingSpotStatusHistory published() {
        return history(ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.ACTIVE, "AI_PASSED", PUBLISHED);
    }

    private static ParkingSpotStatusHistory history(
            ParkingSpotStatus from, ParkingSpotStatus to, String reason, Instant at) {
        return new ParkingSpotStatusHistory(UUID.randomUUID(), SPOT_ID, from, to, reason, at);
    }

    private static OutcomeVerificationSignalData verification(VerificationResult result, Instant at) {
        return new OutcomeVerificationSignalData(UUID.randomUUID(), result, at);
    }
}
