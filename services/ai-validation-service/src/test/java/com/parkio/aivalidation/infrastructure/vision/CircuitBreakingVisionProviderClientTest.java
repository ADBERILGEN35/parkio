package com.parkio.aivalidation.infrastructure.vision;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class CircuitBreakingVisionProviderClientTest {

    private static CircuitBreaker breaker(int window, int minimumCalls) {
        return CircuitBreaker.of("claudeVision", CircuitBreakerConfig.custom()
                .slidingWindowSize(window)
                .minimumNumberOfCalls(minimumCalls)
                .failureRateThreshold(50)
                .waitDurationInOpenState(Duration.ofSeconds(30))
                .build());
    }

    /** Answers with the queued categories as failures, then with a verdict once the queue is empty. */
    private static VisionProviderClient scripted(Deque<VisionProviderException.Category> failures,
                                                 AtomicInteger calls) {
        return new VisionProviderClient() {
            @Override
            public String providerId() {
                return "claude";
            }

            @Override
            public String modelId() {
                return "test";
            }

            @Override
            public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
                calls.incrementAndGet();
                VisionProviderException.Category failure = failures.poll();
                if (failure != null) {
                    throw new VisionProviderException(failure, "scripted " + failure);
                }
                return new VisionAnalysis("LIKELY_PARKING", 0.9, "CLEAR_USABLE_SPACE");
            }
        };
    }

    /**
     * Review finding: refused or truncated photos opened the shared breaker, so the next
     * healthy uploads failed closed for 30 s. They still fail the photo, but the breaker
     * records the call as a success.
     */
    @Test
    void refusalsAndTruncatedAnswersFailThePhotoButDoNotOpenTheBreaker() {
        CircuitBreaker breaker = breaker(10, 2);
        AtomicInteger calls = new AtomicInteger();
        Deque<VisionProviderException.Category> failures = new ArrayDeque<>();
        for (int i = 0; i < 3; i++) {
            failures.add(VisionProviderException.Category.REFUSAL);
            failures.add(VisionProviderException.Category.MAX_TOKENS);
        }
        VisionProviderClient client = new CircuitBreakingVisionProviderClient(scripted(failures, calls), breaker);

        for (int i = 0; i < 3; i++) {
            assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                    .isInstanceOfSatisfying(VisionProviderException.class, ex ->
                            assertThat(ex.category()).isEqualTo(VisionProviderException.Category.REFUSAL));
            assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                    .isInstanceOfSatisfying(VisionProviderException.class, ex ->
                            assertThat(ex.category()).isEqualTo(VisionProviderException.Category.MAX_TOKENS));
        }

        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.CLOSED);
        assertThat(breaker.getMetrics().getNumberOfFailedCalls()).isZero();
        assertThat(breaker.getMetrics().getNumberOfSuccessfulCalls()).isEqualTo(6);
        assertThat(client.analyze(new byte[] {1}, "image/jpeg").verdict()).isEqualTo("LIKELY_PARKING");
        assertThat(calls.get()).isEqualTo(7);
    }

    @Test
    void providerFailuresStillOpenTheBreaker() {
        for (VisionProviderException.Category category : List.of(
                VisionProviderException.Category.TIMEOUT,
                VisionProviderException.Category.HTTP_429,
                VisionProviderException.Category.HTTP_5XX,
                VisionProviderException.Category.HTTP_4XX,
                VisionProviderException.Category.MALFORMED_RESPONSE,
                VisionProviderException.Category.UNAVAILABLE)) {
            CircuitBreaker breaker = breaker(2, 2);
            Deque<VisionProviderException.Category> failures = new ArrayDeque<>(List.of(category, category));
            VisionProviderClient client = new CircuitBreakingVisionProviderClient(
                    scripted(failures, new AtomicInteger()), breaker);

            for (int i = 0; i < 2; i++) {
                assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                        .isInstanceOfSatisfying(VisionProviderException.class, ex ->
                                assertThat(ex.category()).isEqualTo(category));
            }
            assertThat(breaker.getState()).as(category.name()).isEqualTo(CircuitBreaker.State.OPEN);
        }
        assertThat(VisionProviderException.Category.values())
                .as("every category is either photo-specific or listed above")
                .hasSize(8);
    }

    @Test
    void openBreakerFailsImmediatelyAsUnavailable() {
        CircuitBreaker breaker = CircuitBreaker.of("geminiVision", CircuitBreakerConfig.custom()
                .slidingWindowSize(2)
                .minimumNumberOfCalls(2)
                .failureRateThreshold(50)
                .waitDurationInOpenState(Duration.ofSeconds(30))
                .build());

        AtomicInteger calls = new AtomicInteger();
        VisionProviderClient failing = new VisionProviderClient() {
            @Override
            public String providerId() {
                return "gemini";
            }

            @Override
            public String modelId() {
                return "test";
            }

            @Override
            public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
                calls.incrementAndGet();
                throw new VisionProviderException(VisionProviderException.Category.TIMEOUT, "slow");
            }
        };
        VisionProviderClient client = new CircuitBreakingVisionProviderClient(failing, breaker);

        assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                .isInstanceOf(VisionProviderException.class);
        assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                .isInstanceOf(VisionProviderException.class);
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.OPEN);

        int callsBeforeOpen = calls.get();
        assertThatThrownBy(() -> client.analyze(new byte[] {1}, "image/jpeg"))
                .isInstanceOfSatisfying(VisionProviderException.class, ex ->
                        assertThat(ex.category()).isEqualTo(VisionProviderException.Category.UNAVAILABLE)
                                .as("open breaker must fail fast"));
        assertThat(calls.get()).isEqualTo(callsBeforeOpen);
    }

    @Test
    void closeClosesADelegateThatHoldsResources() throws Exception {
        AtomicInteger closed = new AtomicInteger();
        abstract class ClosableClient implements VisionProviderClient, AutoCloseable {
        }
        VisionProviderClient delegate = new ClosableClient() {
            @Override
            public String providerId() {
                return "claude";
            }

            @Override
            public String modelId() {
                return "test";
            }

            @Override
            public VisionAnalysis analyze(byte[] imageBytes, String contentType, ClaimedRegion claimedRegion) {
                throw new UnsupportedOperationException();
            }

            @Override
            public void close() {
                closed.incrementAndGet();
            }
        };

        new CircuitBreakingVisionProviderClient(delegate, CircuitBreaker.ofDefaults("claudeVision")).close();

        assertThat(closed.get()).isEqualTo(1);
    }
}
