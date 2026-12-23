package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import org.junit.jupiter.api.Test;

/**
 * The provider-error counters back the {@code AiVisionProviderRejectingRequests} alert and the
 * validation counters back {@code AiVisionFailClosedShareHigh}. Both alerts use {@code increase()}:
 * a series created by its first increment would hide that increment. The {@code error_type} tag
 * stays bounded.
 */
class VisionMetricsTest {

    private static final String ERRORS = "parkio.ai.vision.provider.errors";
    private static final String VALIDATIONS = "parkio.ai.vision.validations";
    /** The outcomes the fail-closed alert counts: every verdict and FAIL_CLOSED, not REUSED. */
    private static final List<String> COUNTED_OUTCOMES = List.of(
            "LIKELY_PARKING", "UNCERTAIN", "NOT_A_PARKING_SPOT", "FAIL_CLOSED");
    private static final List<String> HTTP_4XX_ERROR_TYPES = List.of(
            "invalid_request_error", "authentication_error", "billing_error", "permission_error",
            "not_found_error", "conflict_error", "request_too_large", "rate_limit_error");

    private static Counter counter(SimpleMeterRegistry registry, String category, String errorType) {
        return registry.find(ERRORS)
                .tags("provider", "claude", "category", category, "error_type", errorType)
                .counter();
    }

    @Test
    void everyAlertedProviderErrorSeriesExistsAtZeroBeforeTheFirstError() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        new VisionMetrics(registry, "claude");

        for (VisionProviderException.Category category : VisionProviderException.Category.values()) {
            Counter counter = counter(registry, category.name().toLowerCase(Locale.ROOT), "other");
            assertThat(counter).as(category.name()).isNotNull();
            assertThat(counter.count()).isZero();
        }
        for (String errorType : HTTP_4XX_ERROR_TYPES) {
            Counter counter = counter(registry, "http_4xx", errorType);
            assertThat(counter).as(errorType).isNotNull();
            assertThat(counter.count()).isZero();
        }
        assertThat(registry.find(ERRORS).counters())
                .hasSize(VisionProviderException.Category.values().length + HTTP_4XX_ERROR_TYPES.size());
    }

    @Test
    void everyOutcomeTheFailClosedAlertCountsExistsAtZeroBeforeTheFirstValidation() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        VisionMetrics metrics = new VisionMetrics(registry, "claude");

        for (String outcome : COUNTED_OUTCOMES) {
            Counter counter = registry.find(VALIDATIONS).tags("provider", "claude", "outcome", outcome).counter();
            assertThat(counter).as(outcome).isNotNull();
            assertThat(counter.count()).isZero();
        }
        assertThat(registry.find(VALIDATIONS).counters()).hasSize(COUNTED_OUTCOMES.size());

        metrics.recordOutcome("FAIL_CLOSED", Duration.ofMillis(5));
        metrics.recordOutcome("REUSED", Duration.ZERO);

        assertThat(registry.find(VALIDATIONS).tags("provider", "claude", "outcome", "FAIL_CLOSED").counter().count())
                .isEqualTo(1.0);
        assertThat(registry.find(VALIDATIONS).tags("provider", "claude", "outcome", "REUSED").counter().count())
                .isEqualTo(1.0);
        assertThat(registry.find(VALIDATIONS).counters()).hasSize(COUNTED_OUTCOMES.size() + 1);
    }

    @Test
    void errorTypesOutsideTheApiSetBecomeOther() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        VisionMetrics metrics = new VisionMetrics(registry, "claude");
        int preRegistered = registry.find(ERRORS).counters().size();

        metrics.recordProviderError(VisionProviderException.Category.HTTP_4XX, "authentication_error");
        metrics.recordProviderError(VisionProviderException.Category.HTTP_4XX, "billing_error");
        metrics.recordProviderError(VisionProviderException.Category.HTTP_4XX, "made_up_error");
        metrics.recordProviderError(VisionProviderException.Category.HTTP_5XX, "overloaded_error");
        metrics.recordProviderError(VisionProviderException.Category.TIMEOUT, null);
        metrics.recordProviderError(VisionProviderException.Category.REFUSAL, null);

        assertThat(counter(registry, "http_4xx", "authentication_error").count()).isEqualTo(1.0);
        assertThat(counter(registry, "http_4xx", "billing_error").count()).isEqualTo(1.0);
        assertThat(counter(registry, "http_4xx", "other").count()).isEqualTo(1.0);
        assertThat(counter(registry, "http_5xx", "overloaded_error").count()).isEqualTo(1.0);
        assertThat(counter(registry, "timeout", "other").count()).isEqualTo(1.0);
        assertThat(counter(registry, "refusal", "other").count()).isEqualTo(1.0);
        assertThat(registry.find(ERRORS).counters()).hasSize(preRegistered + 1); // only http_5xx/overloaded_error is new
        assertThat(VisionMetrics.errorTypeTag("request_too_large")).isEqualTo("request_too_large");
        assertThat(VisionMetrics.errorTypeTag("Authentication_Error")).isEqualTo("other");
    }
}
