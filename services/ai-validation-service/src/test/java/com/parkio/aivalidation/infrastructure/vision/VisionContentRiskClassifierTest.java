package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.aivalidation.application.port.AiValidationResultRepository;
import com.parkio.aivalidation.domain.AiValidationFinding;
import com.parkio.aivalidation.domain.AiValidationResult;
import com.parkio.aivalidation.domain.AiValidationStatus;
import com.parkio.aivalidation.domain.ContentRiskClassifier;
import com.parkio.aivalidation.domain.ContentRiskClassifier.Verdict;
import com.parkio.aivalidation.domain.DecisionSource;
import com.parkio.aivalidation.domain.DeterministicAiValidator;
import com.parkio.aivalidation.domain.ModerationDecision;
import com.parkio.aivalidation.domain.event.AiValidationCompletedEvent;
import com.parkio.aivalidation.infrastructure.config.VisionProperties;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Unit tests for the fail-closed vision classifier: confidence thresholds, every
 * failure mode resolving to UNCERTAIN (never LIKELY_PARKING), and provider-call
 * dedup against persisted conclusive results.
 */
class VisionContentRiskClassifierTest {

    private static final Instant NOW = Instant.parse("2026-07-15T12:00:00Z");
    private static final byte[] JPEG = new byte[] {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1, 2, 3};

    private FakeFetcher fetcher;
    private FakeProvider provider;
    private FakeResults results;
    private VisionProperties properties;
    private SimpleMeterRegistry registry;
    private VisionContentRiskClassifier classifier;

    @BeforeEach
    void setUp() {
        fetcher = new FakeFetcher();
        provider = new FakeProvider();
        results = new FakeResults();
        properties = new VisionProperties();
        registry = new SimpleMeterRegistry();
        classifier = new VisionContentRiskClassifier(fetcher, provider, results, properties,
                new VisionMetrics(registry, "gemini"), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    // --- verdict + confidence policy ---------------------------------------

    @Test
    void confidentLikelyParkingStands() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.92, "EMPTY_SPACE_VISIBLE");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isEqualTo(1);
    }

    @Test
    void weakLikelyParkingStillAcceptsUnderRecallPolicy() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.55, "EMPTY_SPACE_VISIBLE");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.LIKELY_PARKING);
    }

    @Test
    void parkingPhotoWithUnclearLegalityOrAtNightPassesValidation() {
        DeterministicAiValidator validator = new DeterministicAiValidator(classifier);

        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "UNCERTAIN", 0.60, "LEGALITY_UNCERTAIN",
                "FREE", "FITS", "NONE_IN_TARGET", "UNCERTAIN", null, null);
        assertThat(validator.validate(UUID.randomUUID(), null, null, NOW).status())
                .isEqualTo(AiValidationStatus.PASSED);

        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "UNCERTAIN", 0.60, "IMAGE_TOO_DARK",
                "FREE", "FITS", "NONE_IN_TARGET", "UNCERTAIN", null, null);
        assertThat(validator.validate(UUID.randomUUID(), null, null, NOW).status())
                .isEqualTo(AiValidationStatus.PASSED);

        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "UNCERTAIN", 0.60, "IMAGE_TOO_DARK",
                "FREE", "FITS", "BLOCKING_TARGET", "UNCERTAIN", null, null);
        assertThat(validator.validate(UUID.randomUUID(), null, null, NOW).status())
                .isEqualTo(AiValidationStatus.WARNING);
    }

    @Test
    void confidentNotParkingStands() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("NOT_A_PARKING_SPOT", 0.95, "UNRELATED_SUBJECT");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.NOT_A_PARKING_SPOT);
    }

    @Test
    void nearbyBarrierReasonPrefersAcceptWhenParkingRelated() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.99, "NEARBY_BARRIER_NOT_BLOCKING_TARGET");
        assertThat(classifier.classifyDetailed(UUID.randomUUID()).verdict()).isEqualTo(Verdict.LIKELY_PARKING);
    }

    @Test
    void plausibleSpaceBesideCarPrefersAccept() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.95, "POSSIBLE_SPACE_UNCLEAR_ACCESS");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.LIKELY_PARKING);

        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE",
                "FREE", "FITS", "NEARBY_ONLY", "OK", null, null);
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.LIKELY_PARKING);
    }

    @Test
    void targetPhysicallyBlockedRoutesToManualReview() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.96, "TARGET_PHYSICALLY_BLOCKED",
                "BLOCKED", "TOO_SMALL", "BLOCKING_TARGET", "OK", null, null);
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void noPlausibleSpaceAtHighConfidenceRoutesToManualReview() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.99, "NO_PLAUSIBLE_SPACE");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void lowConfidenceRejectDegradesToUncertain() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.4, "NO_PLAUSIBLE_SPACE");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void nonAllowlistedRejectReasonNeverBecomesNotParking() {
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.99, "OTHER");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void weakNotParkingDegradesToUncertainForHumanReview() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("NOT_A_PARKING_SPOT", 0.5, "UNRELATED_SUBJECT");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void uncertainStaysUncertainRegardlessOfConfidence() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("UNCERTAIN", 0.99, "TOO_DARK_OR_BLURRY");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    // --- fail-closed: media retrieval --------------------------------------

    @Test
    void missingMediaFailsClosed() {
        fetcher.failure = new MediaContentException(MediaContentException.Reason.NOT_FOUND, "gone");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
        assertThat(provider.calls).isZero();
        assertThat(failClosedCount()).isEqualTo(1.0);
    }

    @Test
    void oversizedImageFailsClosed() {
        fetcher.failure = new MediaContentException(MediaContentException.Reason.TOO_LARGE, "big");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void unsupportedContentTypeFailsClosed() {
        fetcher.failure = new MediaContentException(MediaContentException.Reason.UNSUPPORTED_TYPE, "gif");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    @Test
    void mediaServiceOutageFailsClosed() {
        fetcher.failure = new MediaContentException(MediaContentException.Reason.UNAVAILABLE, "down");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    // --- fail-closed: provider ----------------------------------------------

    @Test
    void providerFailuresNeverProduceLikelyParking() {
        for (VisionProviderException.Category category : VisionProviderException.Category.values()) {
            provider.failure = new VisionProviderException(category, category.name());
            assertThat(classifier.classify(UUID.randomUUID()))
                    .as("category %s", category)
                    .isEqualTo(Verdict.UNCERTAIN);
        }
    }

    @Test
    void unexpectedRuntimeFailureFailsClosed() {
        provider.runtimeFailure = new IllegalStateException("boom");
        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
    }

    // --- provider-call dedup -------------------------------------------------

    @Test
    void passedHistoryReusesLikelyParkingWithoutProviderCall() {
        UUID mediaId = UUID.randomUUID();
        results.add(resultFor(mediaId, Verdict.LIKELY_PARKING));

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isZero();
        assertThat(fetcher.calls).isZero();
    }

    @Test
    void failedHistoryReusesNotParkingWithoutProviderCall() {
        UUID mediaId = UUID.randomUUID();
        results.add(resultFor(mediaId, Verdict.NOT_A_PARKING_SPOT));

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.NOT_A_PARKING_SPOT);
        assertThat(provider.calls).isZero();
    }

    @Test
    void reusedRejectionKeepsTheRejectionReasonAndAssessments() {
        UUID mediaId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        DeterministicAiValidator validator = new DeterministicAiValidator(classifier);
        provider.analysis = new VisionProviderClient.VisionAnalysis(
                "NOT_A_PARKING_SPOT", 0.97, "IMAGE_TOO_DARK",
                "UNCLEAR", "UNKNOWN", "UNKNOWN", "UNKNOWN", null, null);
        AiValidationResult uploaded = results.save(validator.validate(mediaId, null, null, NOW));
        String rejection = AiValidationCompletedEvent.of(uploaded, NOW).rejectionReasonCode();
        assertThat(rejection).isNotNull();

        var reused = classifier.classifyDetailed(mediaId);
        AiValidationResult spotResult = validator.validate(mediaId, spotId, null, NOW);

        assertThat(provider.calls).isEqualTo(1);
        assertThat(reused.provenance().decisionSource()).isEqualTo(DecisionSource.REUSED);
        assertThat(reused.rejectionReasonCode()).isEqualTo(rejection);
        assertThat(reused.reasonCode()).isEqualTo("IMAGE_TOO_DARK");
        assertThat(reused.claimedRegionAssessment()).isEqualTo("UNCLEAR");
        assertThat(reused.moderationDecision()).isEqualTo(ModerationDecision.AUTO_REJECT);
        assertThat(reused.moderationSignals()).isNotNull();
        AiValidationCompletedEvent event = AiValidationCompletedEvent.of(spotResult, NOW);
        assertThat(event.parkingSpotId()).isEqualTo(spotId);
        assertThat(event.status()).isEqualTo(uploaded.status());
        assertThat(event.rejectionReasonCode()).isEqualTo(rejection);
        assertThat(messages(spotResult)).containsAll(messagesWithPrefix(uploaded, "assessment:"));
        assertThat(messages(spotResult)).containsAll(messagesWithPrefix(uploaded, "moderation_"));
    }

    @Test
    void reusedPassKeepsTheModelReasonWithoutARejection() {
        UUID mediaId = UUID.randomUUID();
        DeterministicAiValidator validator = new DeterministicAiValidator(classifier);
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE");
        results.save(validator.validate(mediaId, null, null, NOW));

        var reused = classifier.classifyDetailed(mediaId);

        assertThat(provider.calls).isEqualTo(1);
        assertThat(reused.verdict()).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(reused.reasonCode()).isEqualTo("CLEAR_USABLE_SPACE");
        assertThat(reused.rejectionReasonCode()).isNull();
    }

    @Test
    void infrastructureWarningIsNotReusedAsSemanticCache() {
        UUID mediaId = UUID.randomUUID();
        results.add(infraWarning(mediaId));
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.9, "EMPTY_SPACE_VISIBLE");

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isEqualTo(1);
    }

    @Test
    void semanticUncertainWithinTtlIsReused() {
        UUID mediaId = UUID.randomUUID();
        results.add(resultFor(mediaId, Verdict.UNCERTAIN));
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.9, "EMPTY_SPACE_VISIBLE");

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.UNCERTAIN);
        assertThat(provider.calls).isZero();
    }

    @Test
    void otherMediaHistoryDoesNotAffectClassification() {
        results.add(resultFor(UUID.randomUUID(), Verdict.LIKELY_PARKING));
        provider.analysis = new VisionProviderClient.VisionAnalysis("UNCERTAIN", 0.4, "OTHER");

        assertThat(classifier.classify(UUID.randomUUID())).isEqualTo(Verdict.UNCERTAIN);
        assertThat(provider.calls).isEqualTo(1);
    }

    @Test
    void simultaneousClassifySharesOneProviderCall() throws Exception {
        UUID mediaId = UUID.randomUUID();
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.95, "EMPTY_SPACE_VISIBLE");
        provider.delayMs = 150;

        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(4);
        try {
            var futures = java.util.List.of(
                    pool.submit(() -> classifier.classify(mediaId)),
                    pool.submit(() -> classifier.classify(mediaId)),
                    pool.submit(() -> classifier.classify(mediaId)),
                    pool.submit(() -> classifier.classify(mediaId)));
            for (var f : futures) {
                assertThat(f.get()).isEqualTo(Verdict.LIKELY_PARKING);
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(provider.calls).isEqualTo(1);
        assertThat(fetcher.calls).isEqualTo(1);
    }

    @Test
    void failureReleasesSingleFlightGuardForRetry() {
        UUID mediaId = UUID.randomUUID();
        provider.runtimeFailure = new IllegalStateException("boom");
        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.UNCERTAIN);

        provider.runtimeFailure = null;
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.9, "EMPTY_SPACE_VISIBLE");
        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isEqualTo(2);
    }

    // --- version-gated reuse -------------------------------------------------

    @Test
    void crossVersionPassedIsNotReusedAndReRunsUnderCurrentVersion() {
        UUID mediaId = UUID.randomUUID();
        results.add(withProvenance(
                new DeterministicAiValidator(id -> Verdict.LIKELY_PARKING).validate(mediaId, null, null, NOW),
                staleVersionProvenance()));
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE");

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isEqualTo(1);
        // classifyDetailed performs the reuse lookup twice (initial + re-check under the
        // single-flight guard), so a stale result is detected >= once; never reused.
        assertThat(versionMismatchCount()).isGreaterThanOrEqualTo(1.0);
        assertThat(reuseCount()).isZero();
    }

    @Test
    void legacyNullProvenanceIsNotReusedAndReRuns() {
        UUID mediaId = UUID.randomUUID();
        // Base fixture carries heuristic (all-null version tuple) provenance = legacy row.
        results.add(new DeterministicAiValidator(id -> Verdict.LIKELY_PARKING).validate(mediaId, null, null, NOW));
        provider.analysis = new VisionProviderClient.VisionAnalysis("UNCERTAIN", 0.4, "OTHER");

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.UNCERTAIN);
        assertThat(provider.calls).isEqualTo(1);
        assertThat(versionMismatchCount()).isGreaterThanOrEqualTo(1.0);
    }

    @Test
    void matchingVersionReuseIncrementsReuseCounterAndSkipsProvider() {
        UUID mediaId = UUID.randomUUID();
        results.add(resultFor(mediaId, Verdict.LIKELY_PARKING));

        assertThat(classifier.classify(mediaId)).isEqualTo(Verdict.LIKELY_PARKING);
        assertThat(provider.calls).isZero();
        assertThat(reuseCount()).isEqualTo(1.0);
    }

    @Test
    void freshClassificationPersistsAutomatedProvenanceWithHashAndIdentity() {
        provider.analysis = new VisionProviderClient.VisionAnalysis("LIKELY_PARKING", 0.92, "CLEAR_USABLE_SPACE");
        var classification = classifier.classifyDetailed(UUID.randomUUID());

        var prov = classification.provenance();
        assertThat(prov).isNotNull();
        assertThat(prov.decisionSource())
                .isEqualTo(com.parkio.aivalidation.domain.DecisionSource.AUTOMATED);
        assertThat(prov.modelId()).isEqualTo("test-model");
        assertThat(prov.promptVersion()).isEqualTo(properties.getPromptVersion());
        assertThat(prov.canonicalImageHash()).hasSize(64);
        assertThat(prov.requestIdentity()).hasSize(64);
        assertThat(prov.rawConfidence()).isEqualTo(0.92);
    }

    // --- helpers --------------------------------------------------------------

    private static List<String> messages(AiValidationResult result) {
        return result.findings().stream().map(AiValidationFinding::message).toList();
    }

    private static List<String> messagesWithPrefix(AiValidationResult result, String prefix) {
        List<String> matching = messages(result).stream()
                .filter(m -> m != null && m.startsWith(prefix))
                .toList();
        assertThat(matching).as("findings with prefix %s", prefix).isNotEmpty();
        return matching;
    }

    private double failClosedCount() {
        return registry.counter("parkio.ai.vision.validations",
                "provider", "gemini", "outcome", "FAIL_CLOSED").count();
    }

    private double reuseCount() {
        return registry.counter("parkio.ai.vision.reuse", "provider", "gemini").count();
    }

    private double versionMismatchCount() {
        return registry.counter("parkio.ai.vision.reuse.version_mismatch", "provider", "gemini").count();
    }

    private static AiValidationResult withProvenance(
            AiValidationResult base, com.parkio.aivalidation.domain.ModerationProvenance provenance) {
        return new AiValidationResult(base.id(), base.mediaId(), base.parkingSpotId().orElse(null),
                base.requestedByUserId().orElse(null), base.status(), base.emptySpaceConfidence(),
                base.legalRiskScore(), base.imageQualityScore(), base.aiConfidence(), base.findings(),
                base.vehicleFitEstimates(), provenance, base.createdAt(), base.version());
    }

    /** Complete but out-of-date version tuple (old prompt) → must not be reused. */
    private com.parkio.aivalidation.domain.ModerationProvenance staleVersionProvenance() {
        return new com.parkio.aivalidation.domain.ModerationProvenance(
                com.parkio.aivalidation.domain.DecisionSource.AUTOMATED,
                provider.providerId(), provider.modelId(), provider.modelVersion(),
                "OLD-PROMPT-VERSION", properties.getPolicyVersion(), properties.getThresholdVersion(),
                "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                0.90, "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210", "v1");
    }

    /**
     * Builds a persisted-result fixture whose status matches the given verdict AND whose
     * provenance version tuple matches the classifier's current configuration, so that
     * version-gated reuse applies (a mismatched tuple would force a re-run instead).
     */
    private AiValidationResult resultFor(UUID mediaId, Verdict verdict) {
        AiValidationResult base = new DeterministicAiValidator(id -> verdict)
                .validate(mediaId, null, null, NOW);
        return new AiValidationResult(base.id(), base.mediaId(), base.parkingSpotId().orElse(null),
                base.requestedByUserId().orElse(null), base.status(), base.emptySpaceConfidence(),
                base.legalRiskScore(), base.imageQualityScore(), base.aiConfidence(), base.findings(),
                base.vehicleFitEstimates(), matchingProvenance(), base.createdAt(), base.version());
    }

    /** Provenance whose version tuple equals the classifier's current template (reusable). */
    private com.parkio.aivalidation.domain.ModerationProvenance matchingProvenance() {
        return new com.parkio.aivalidation.domain.ModerationProvenance(
                com.parkio.aivalidation.domain.DecisionSource.AUTOMATED,
                provider.providerId(), provider.modelId(), provider.modelVersion(),
                properties.getPromptVersion(), properties.getPolicyVersion(),
                properties.getThresholdVersion(),
                "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                0.90, "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210", "v1");
    }

    private static AiValidationResult infraWarning(UUID mediaId) {
        ContentRiskClassifier infrastructure = new ContentRiskClassifier() {
            @Override
            public Verdict classify(UUID id) {
                return Verdict.UNCERTAIN;
            }

            @Override
            public com.parkio.aivalidation.domain.ContentClassification classifyDetailed(UUID id) {
                return com.parkio.aivalidation.domain.ContentClassification.infrastructure("timeout");
            }
        };
        return new DeterministicAiValidator(infrastructure).validate(mediaId, null, null, NOW);
    }

    private static final class FakeFetcher implements MediaContentFetcher {
        private MediaContentException failure;
        private int calls;

        @Override
        public MediaContent fetch(UUID mediaId) {
            calls++;
            if (failure != null) {
                throw failure;
            }
            return new MediaContent(JPEG, "image/jpeg");
        }
    }

    private static final class FakeProvider implements VisionProviderClient {
        private VisionAnalysis analysis =
                new VisionAnalysis("UNCERTAIN", 0.5, "OTHER");
        private VisionProviderException failure;
        private RuntimeException runtimeFailure;
        private int calls;
        private long delayMs;

        @Override
        public String providerId() {
            return "gemini";
        }

        @Override
        public String modelId() {
            return "test-model";
        }

        @Override
        public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
            calls++;
            if (delayMs > 0) {
                try {
                    Thread.sleep(delayMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            if (failure != null) {
                throw failure;
            }
            if (runtimeFailure != null) {
                throw runtimeFailure;
            }
            return analysis;
        }
    }

    private static final class FakeResults implements AiValidationResultRepository {
        private final List<AiValidationResult> stored = new ArrayList<>();

        void add(AiValidationResult result) {
            stored.add(result);
        }

        @Override
        public AiValidationResult save(AiValidationResult result) {
            stored.add(result);
            return result;
        }

        @Override
        public Optional<AiValidationResult> findById(UUID id) {
            return stored.stream().filter(r -> r.id().equals(id)).findFirst();
        }

        @Override
        public List<AiValidationResult> findByMediaId(UUID mediaId) {
            return stored.stream().filter(r -> r.mediaId().equals(mediaId)).toList();
        }

        @Override
        public List<AiValidationResult> findByParkingSpotId(UUID parkingSpotId) {
            return stored.stream()
                    .filter(r -> r.parkingSpotId().map(parkingSpotId::equals).orElse(false))
                    .toList();
        }
    }
}
