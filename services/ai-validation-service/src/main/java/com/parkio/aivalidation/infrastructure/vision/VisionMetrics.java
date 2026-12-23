package com.parkio.aivalidation.infrastructure.vision;

import com.parkio.aivalidation.domain.ContentRiskClassifier;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Micrometer instrumentation for the vision pipeline.
 */
public class VisionMetrics {

    static final String PROVIDER_ERRORS = "parkio.ai.vision.provider.errors";
    static final String VALIDATIONS = "parkio.ai.vision.validations";

    /** The {@code outcome} of a validation that failed closed. */
    static final String FAIL_CLOSED_OUTCOME = "FAIL_CLOSED";

    /**
     * Values of the {@code error_type} tag on {@link #PROVIDER_ERRORS}: the Claude API's
     * documented error types. Any other value, and every failure without such an error
     * response (Gemini, timeouts, refusals, an open breaker), is {@link #OTHER_ERROR_TYPE}, so
     * the series count stays bounded.
     */
    static final Set<String> API_ERROR_TYPES = Set.of(
            "invalid_request_error", "authentication_error", "billing_error", "permission_error",
            "not_found_error", "conflict_error", "request_too_large", "rate_limit_error", "timeout_error",
            "api_error", "overloaded_error");
    static final String OTHER_ERROR_TYPE = "other";

    /** The error types a non-retryable 4xx can carry (a spend-limit 429 is one of them). */
    private static final Set<String> HTTP_4XX_ERROR_TYPES = Set.of(
            "invalid_request_error", "authentication_error", "billing_error", "permission_error",
            "not_found_error", "conflict_error", "request_too_large", "rate_limit_error");

    private final MeterRegistry registry;
    private final String provider;
    private final AtomicLong lastSuccessEpochSeconds = new AtomicLong(0);

    public VisionMetrics(MeterRegistry registry, String provider) {
        this.registry = registry;
        this.provider = provider;
        registry.gauge("parkio.ai.vision.last_success_epoch_seconds", lastSuccessEpochSeconds);
        // The provider-error series the alert rules read start at 0, so increase() in
        // docker/prometheus/alerts.yml (parkio-ai-vision) sees the first error too: every
        // category without an error type, and every error type a 4xx can carry.
        for (VisionProviderException.Category category : VisionProviderException.Category.values()) {
            providerErrors(category, OTHER_ERROR_TYPE);
        }
        for (String errorType : HTTP_4XX_ERROR_TYPES) {
            providerErrors(VisionProviderException.Category.HTTP_4XX, errorType);
        }
        // Likewise every outcome AiVisionFailClosedShareHigh counts: each verdict and FAIL_CLOSED.
        // REUSED makes no provider call and is left out of the alert.
        for (ContentRiskClassifier.Verdict verdict : ContentRiskClassifier.Verdict.values()) {
            validations(verdict.name());
        }
        validations(FAIL_CLOSED_OUTCOME);
    }

    public void recordOutcome(String outcome, Duration duration) {
        validations(outcome).increment();
        Timer.builder("parkio.ai.vision.duration")
                .description("End-to-end vision classification latency")
                .tag("provider", provider)
                .tag("outcome", outcome)
                .register(registry)
                .record(duration);
    }

    /**
     * Counts a failed provider call. {@code errorType} is the provider's own error type
     * ({@link VisionProviderException#errorType()}); values outside {@link #API_ERROR_TYPES}
     * become {@link #OTHER_ERROR_TYPE}.
     */
    public void recordProviderError(VisionProviderException.Category category, String errorType) {
        providerErrors(category, errorTypeTag(errorType)).increment();
    }

    static String errorTypeTag(String errorType) {
        return errorType != null && API_ERROR_TYPES.contains(errorType) ? errorType : OTHER_ERROR_TYPE;
    }

    private Counter validations(String outcome) {
        return registry.counter(VALIDATIONS, "provider", provider, "outcome", outcome);
    }

    private Counter providerErrors(VisionProviderException.Category category, String errorType) {
        return registry.counter(PROVIDER_ERRORS, "provider", provider,
                "category", category.name().toLowerCase(Locale.ROOT), "error_type", errorType);
    }

    public void recordFailClosed(String reason) {
        registry.counter("parkio.ai.vision.fail.closed",
                "provider", provider, "reason", reason).increment();
    }

    /** A prior result was reused because its version tuple matched the current one. */
    public void recordReuse() {
        registry.counter("parkio.ai.vision.reuse", "provider", provider).increment();
    }

    /**
     * A prior result was NOT reused because its model/prompt/policy/threshold version
     * (or a legacy incomplete tuple) differed from the current configuration; the
     * classifier re-ran instead of reusing a cross-version decision.
     */
    public void recordVersionMismatchRerun() {
        registry.counter("parkio.ai.vision.reuse.version_mismatch", "provider", provider).increment();
    }

    public void recordUsage(VisionProviderClient.VisionAnalysis.Usage usage) {
        if (usage == null) {
            return;
        }
        registry.counter("parkio.ai.vision.tokens",
                "provider", provider, "type", "prompt").increment(usage.promptTokens());
        registry.counter("parkio.ai.vision.tokens",
                "provider", provider, "type", "candidates").increment(usage.candidatesTokens());
        registry.counter("parkio.ai.vision.tokens",
                "provider", provider, "type", "total").increment(usage.totalTokens());
    }

    public void recordBytes(int originalBytes, int renditionBytes) {
        registry.summary("parkio.ai.vision.image_bytes", "provider", provider, "stage", "original")
                .record(originalBytes);
        registry.summary("parkio.ai.vision.image_bytes", "provider", provider, "stage", "rendition")
                .record(renditionBytes);
    }

    public void recordModerationDecision(String decision, String reasonCode) {
        registry.counter("parkio.ai.vision.moderation.decision",
                "provider", provider, "decision", decision).increment();
        if (reasonCode != null && !reasonCode.isBlank()) {
            registry.counter("parkio.ai.vision.moderation.reason",
                    "provider", provider, "reason_code", reasonCode).increment();
        }
    }

    public void markSuccess() {
        lastSuccessEpochSeconds.set(System.currentTimeMillis() / 1000L);
    }

    public long lastSuccessEpochSeconds() {
        return lastSuccessEpochSeconds.get();
    }
}
