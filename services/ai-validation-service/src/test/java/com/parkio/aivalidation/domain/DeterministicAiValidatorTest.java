package com.parkio.aivalidation.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.aivalidation.infrastructure.classifier.HeuristicContentRiskClassifier;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Classifier-driven outcomes for the placeholder validator (fail-closed by default). */
class DeterministicAiValidatorTest {

    private static final Instant NOW = Instant.parse("2026-06-08T12:00:00Z");

    @AfterEach
    void tearDown() {
        HeuristicContentRiskClassifier.clearAllOverrides();
    }

    @Test
    void defaultUncertainProducesWarning() {
        UUID mediaId = UUID.randomUUID();
        DeterministicAiValidator validator = new DeterministicAiValidator(new HeuristicContentRiskClassifier());

        AiValidationResult result = validator.validate(mediaId, null, null, NOW);

        assertThat(result.status()).isEqualTo(AiValidationStatus.WARNING);
        assertThat(result.aiConfidence()).isLessThan(50);
        assertThat(result.detectedRiskTypes()).doesNotContain(AiRiskType.NOT_A_PARKING_SPOT);
    }

    @Test
    void likelyParkingOverrideProducesPassed() {
        UUID mediaId = UUID.randomUUID();
        HeuristicContentRiskClassifier.putOverride(mediaId, ContentRiskClassifier.Verdict.LIKELY_PARKING);
        DeterministicAiValidator validator = new DeterministicAiValidator(new HeuristicContentRiskClassifier());

        AiValidationResult result = validator.validate(mediaId, UUID.randomUUID(), null, NOW);

        assertThat(result.status()).isEqualTo(AiValidationStatus.PASSED);
        assertThat(result.detectedRiskTypes()).isEmpty();
    }

    @Test
    void notAParkingSpotOverrideProducesFailed() {
        UUID mediaId = UUID.randomUUID();
        HeuristicContentRiskClassifier.putOverride(mediaId, ContentRiskClassifier.Verdict.NOT_A_PARKING_SPOT);
        DeterministicAiValidator validator = new DeterministicAiValidator(new HeuristicContentRiskClassifier());

        AiValidationResult result = validator.validate(mediaId, UUID.randomUUID(), null, NOW);

        assertThat(result.status()).isEqualTo(AiValidationStatus.FAILED);
        assertThat(result.detectedRiskTypes()).contains(AiRiskType.NOT_A_PARKING_SPOT);
        assertThat(result.imageQualityScore()).isLessThan(25);
    }

    @Test
    void uncertainClassificationCarriesReviewExplanationAndNeverFailsFromLowConfidence() {
        UUID mediaId = UUID.randomUUID();
        ContentRiskClassifier classifier = new ContentRiskClassifier() {
            @Override
            public Verdict classify(UUID id) {
                return Verdict.UNCERTAIN;
            }

            @Override
            public ContentClassification classifyDetailed(UUID id) {
                return ContentClassification.semantic(
                        Verdict.UNCERTAIN,
                        "NEARBY_BARRIER_NOT_BLOCKING_TARGET",
                        "UNCERTAIN",
                        "UNCERTAIN",
                        "NEARBY_ONLY",
                        "OK");
            }
        };
        DeterministicAiValidator validator = new DeterministicAiValidator(classifier);

        AiValidationResult result = validator.validate(mediaId, null, null, NOW);

        assertThat(result.status()).isEqualTo(AiValidationStatus.WARNING);
        assertThat(AiValidationDecision.from(result.status())).isEqualTo(AiValidationDecision.REVIEW);
        assertThat(result.aiConfidence()).isLessThan(50);
        assertThat(result.findings()).anyMatch(f ->
                DeterministicAiValidator.REVIEW_EXPLANATION_KEY.equals(f.message()));
        assertThat(result.findings()).anyMatch(f ->
                f.message() != null
                        && f.message().startsWith(DeterministicAiValidator.REASON_CODE_PREFIX
                        + "NEARBY_BARRIER_NOT_BLOCKING_TARGET"));
    }

    @Test
    void aProviderAnswerGivesTheSameResultForEveryPhotoAndInventsNothing() {
        ModerationProvenance provenance = new ModerationProvenance(DecisionSource.AUTOMATED, "claude",
                "claude-haiku-5-5", null, "p1", "policy-1", "t1", null, 0.9, null, null);
        ContentRiskClassifier classifier = new ContentRiskClassifier() {
            @Override
            public Verdict classify(UUID mediaId) {
                return Verdict.LIKELY_PARKING;
            }

            @Override
            public ContentClassification classifyDetailed(UUID mediaId) {
                return ContentClassification.semantic(Verdict.LIKELY_PARKING, "parking_context")
                        .withProvenance(provenance);
            }
        };
        DeterministicAiValidator validator = new DeterministicAiValidator(classifier);

        AiValidationResult first = validator.validate(UUID.randomUUID(), UUID.randomUUID(), null, NOW);
        AiValidationResult second = validator.validate(UUID.randomUUID(), UUID.randomUUID(), null, NOW);

        for (AiValidationResult result : java.util.List.of(first, second)) {
            assertThat(result.status()).isEqualTo(AiValidationStatus.PASSED);
            assertThat(result.vehicleFitEstimates()).isEmpty();
            assertThat(result.findings()).extracting(AiValidationFinding::message)
                    .doesNotContain("Parking space is visible in the image.", "An empty space appears present.",
                            "Space appears to fit common vehicle sizes.", "Image quality is acceptable.");
        }
        assertThat(second.imageQualityScore()).isEqualTo(first.imageQualityScore());
        assertThat(second.emptySpaceConfidence()).isEqualTo(first.emptySpaceConfidence());
        assertThat(second.legalRiskScore()).isEqualTo(first.legalRiskScore());
        assertThat(second.aiConfidence()).isEqualTo(first.aiConfidence());
    }

    /**
     * Without a spot, moderation-service opens a case about a photo only for a legal risk, and media-service's
     * clean-up of unused photos does not ask it about cases. No verdict reports a legal risk today; whoever adds
     * one has to teach the clean-up to keep a photo with an open case first (media-service README, "Owner step").
     */
    @ParameterizedTest
    @EnumSource(ContentRiskClassifier.Verdict.class)
    void noVerdictReportsALegalRisk(ContentRiskClassifier.Verdict verdict) {
        AiValidationResult result = new DeterministicAiValidator(mediaId -> verdict)
                .validate(UUID.randomUUID(), null, null, NOW);

        assertThat(result.legalRiskScore()).isLessThan(AiValidationStatusPolicy.LEGAL_RISK_WARNING_AT);
        assertThat(result.detectedRiskTypes()).noneMatch(AiRiskType::isLegalRisk);
    }

    @Test
    void placeholderScoresDoNotDependOnTheMediaId() {
        DeterministicAiValidator validator = new DeterministicAiValidator(new HeuristicContentRiskClassifier());

        AiValidationResult first = validator.validate(UUID.randomUUID(), null, null, NOW);
        AiValidationResult second = validator.validate(UUID.randomUUID(), null, null, NOW);

        assertThat(second.imageQualityScore()).isEqualTo(first.imageQualityScore());
        assertThat(second.emptySpaceConfidence()).isEqualTo(first.emptySpaceConfidence());
        assertThat(second.legalRiskScore()).isEqualTo(first.legalRiskScore());
    }
}
