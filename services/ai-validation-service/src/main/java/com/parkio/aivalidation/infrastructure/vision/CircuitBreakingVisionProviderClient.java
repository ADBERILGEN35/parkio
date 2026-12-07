package com.parkio.aivalidation.infrastructure.vision;

import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;

/**
 * Decorates a {@link VisionProviderClient} with a Resilience4j circuit breaker.
 * Open breaker fails immediately (UNCERTAIN path) without spending the full timeout.
 * A photo-specific outcome (a refusal, or an answer cut off at the token limit) still
 * fails that photo closed, but counts as a successful call: the provider answered, so a
 * few unusual photos cannot open the breaker for healthy uploads. Gemini and Claude share
 * this rule. Closing it closes a delegate that holds resources (the Claude SDK client).
 */
public final class CircuitBreakingVisionProviderClient implements VisionProviderClient, AutoCloseable {

    private final VisionProviderClient delegate;
    private final CircuitBreaker circuitBreaker;

    public CircuitBreakingVisionProviderClient(VisionProviderClient delegate,
                                               CircuitBreaker circuitBreaker) {
        this.delegate = delegate;
        this.circuitBreaker = circuitBreaker;
    }

    @Override
    public String providerId() {
        return delegate.providerId();
    }

    @Override
    public String modelId() {
        return delegate.modelId();
    }

    @Override
    public String modelVersion() {
        return delegate.modelVersion();
    }

    @Override
    public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
        Outcome outcome;
        try {
            outcome = circuitBreaker.executeSupplier(() -> call(imageBytes, contentType, claimedRegion));
        } catch (CallNotPermittedException ex) {
            throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE,
                    "vision circuit breaker open", ex);
        } catch (VisionProviderException ex) {
            throw ex;
        } catch (RuntimeException ex) {
            throw new VisionProviderException(VisionProviderException.Category.UNAVAILABLE,
                    "vision circuit breaker call failed", ex);
        }
        if (outcome.photoSpecificFailure() != null) {
            throw outcome.photoSpecificFailure();
        }
        return outcome.analysis();
    }

    /** Runs inside the breaker; a photo-specific failure returns, so it is recorded as a success. */
    private Outcome call(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
        try {
            return new Outcome(delegate.analyze(imageBytes, contentType, claimedRegion), null);
        } catch (VisionProviderException ex) {
            if (isPhotoSpecific(ex.category())) {
                return new Outcome(null, ex);
            }
            throw ex;
        }
    }

    /**
     * Outcomes that depend on the photo, not on the provider's health. Timeouts, 429, 5xx,
     * 4xx, malformed answers and an unavailable provider still count as failures.
     */
    static boolean isPhotoSpecific(VisionProviderException.Category category) {
        return category == VisionProviderException.Category.REFUSAL
                || category == VisionProviderException.Category.MAX_TOKENS;
    }

    private record Outcome(VisionAnalysis analysis, VisionProviderException photoSpecificFailure) {
    }

    @Override
    public void close() throws Exception {
        if (delegate instanceof AutoCloseable closeable) {
            closeable.close();
        }
    }
}
