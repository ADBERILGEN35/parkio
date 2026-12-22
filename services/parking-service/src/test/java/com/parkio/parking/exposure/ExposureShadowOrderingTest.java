package com.parkio.parking.exposure;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ExposureShadowOrderingTest {

    private static final Instant NOW = Instant.parse("2026-07-28T10:00:00Z");
    private final ExposureEngine engine = new ExposureEngine();

    /** An ineligible candidate never outranks one that may be shown, whatever its distance. */
    @Test
    void eligibleCandidatesComeBeforeIneligibleOnes() {
        ExposureEvaluation nearButExpired = evaluate(10, ExposureAvailabilityState.EXPIRED);
        ExposureEvaluation farButAvailable = evaluate(900, ExposureAvailabilityState.AVAILABLE);

        List<ShadowExposurePosition> order =
                ExposureShadowOrdering.shadowOrder(List.of(nearButExpired, farButAvailable));

        assertThat(nearButExpired.eligible()).isFalse();
        assertThat(order).extracting(ShadowExposurePosition::candidateId).containsExactly(
                farButAvailable.evidence().candidateId(), nearButExpired.evidence().candidateId());
    }

    /** Among eligible candidates the score decides before the distance. */
    @Test
    void aHigherScoreComesBeforeAShorterDistance() {
        ExposureEvaluation closerButTaken = evaluate(300, ExposureAvailabilityState.LIKELY_OCCUPIED);
        ExposureEvaluation fartherButFree = evaluate(310, ExposureAvailabilityState.AVAILABLE);
        assertThat(closerButTaken.eligible()).isTrue();
        assertThat(fartherButFree.score().total()).isGreaterThan(closerButTaken.score().total());

        assertThat(ExposureShadowOrdering.shadowOrder(List.of(closerButTaken, fartherButFree)))
                .extracting(ShadowExposurePosition::candidateId)
                .containsExactly(fartherButFree.evidence().candidateId(), closerButTaken.evidence().candidateId());
    }

    @Test
    void aListAlreadyInShadowOrderShowsNoMovement() {
        ExposureEvaluation first = evaluate(100, ExposureAvailabilityState.AVAILABLE);
        ExposureEvaluation second = evaluate(700, ExposureAvailabilityState.AVAILABLE);
        ExposureEvaluation hidden = evaluate(50, ExposureAvailabilityState.EXPIRED);

        ExposureComparison comparison = ExposureShadowOrdering.compare(
                new ExposureQueryContext("NEARBY", "R500_1500", "L1_10", "4100:2900", false),
                ExposurePolicyConfig.POLICY_VERSION,
                ExposureSnapshotSchemaVersion.V1,
                List.of(first.evidence().candidateId(), second.evidence().candidateId(),
                        hidden.evidence().candidateId()),
                List.of(first, second, hidden),
                NOW);

        assertThat(comparison.sameTop1()).isTrue();
        assertThat(comparison.maxRankMovement()).isZero();
    }

    private ExposureEvaluation evaluate(int distanceMeters, ExposureAvailabilityState availability) {
        return engine.evaluate(
                new ExposureEvidence(
                        new ExposureCandidateId(UUID.randomUUID()),
                        distanceMeters,
                        1_000,
                        ExposurePublicationQuality.ACTIVE,
                        availability,
                        ExposureVehicleMatch.NOT_REQUESTED,
                        ExposureTrustLevel.UNKNOWN,
                        NOW.minusSeconds(60),
                        NOW.minusSeconds(60),
                        NOW.plusSeconds(600),
                        "FRESH",
                        "NEAR",
                        true),
                new ExposureEvaluationContext(
                        NOW, ExposurePolicyConfig.POLICY_VERSION, ExposureSnapshotSchemaVersion.V1));
    }
}
