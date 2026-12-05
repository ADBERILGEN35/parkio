package com.parkio.aivalidation.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.aivalidation.domain.ContentRiskClassifier;
import com.parkio.aivalidation.domain.DeterministicAiValidator;
import com.parkio.aivalidation.infrastructure.classifier.HeuristicContentRiskClassifier;
import com.parkio.aivalidation.infrastructure.vision.VisionContentRiskClassifier;
import com.parkio.aivalidation.infrastructure.vision.VisionProviderClient;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;

/**
 * Provider switching is configuration-driven: the heuristic classifier stays the
 * default (no provider config), while {@code parkio.ai.vision.provider=gemini} or
 * {@code claude} makes the vision classifier primary without touching the domain wiring.
 */
class VisionClassifierWiringTest {

    @Nested
    @SpringBootTest
    class HeuristicByDefault {

        @Autowired
        private ContentRiskClassifier classifier;

        @Autowired
        private ApplicationContext context;

        @Test
        void heuristicClassifierIsTheOnlyImplementation() {
            assertThat(classifier).isInstanceOf(HeuristicContentRiskClassifier.class);
            assertThat(context.getBeanNamesForType(VisionContentRiskClassifier.class)).isEmpty();
        }
    }

    @Nested
    @SpringBootTest(properties = {
            "parkio.ai.vision.provider=gemini",
            "parkio.ai.vision.gemini.api-key=test-only-key",
            "parkio.ai.vision.gemini.base-url=http://localhost:1",
            "parkio.ai.vision.media-client.base-url=http://localhost:1"
    })
    class GeminiEnabled {

        @Autowired
        private ContentRiskClassifier classifier;

        @Autowired
        private DeterministicAiValidator validator;

        @Autowired
        private MeterRegistry meters;

        @Test
        void visionClassifierBecomesPrimary() {
            assertThat(classifier).isInstanceOf(VisionContentRiskClassifier.class);
            assertThat(validator).isNotNull();
        }

        @Test
        void theSeriesTheVisionAlertsReadExist() {
            assertAlertSeries(meters, "geminiVision", "gemini");
        }
    }

    @Nested
    @SpringBootTest(properties = {
            "parkio.ai.vision.provider=claude",
            "parkio.ai.vision.claude.api-key=test-key",
            "parkio.ai.vision.claude.base-url=http://localhost:1",
            "parkio.ai.vision.media-client.base-url=http://localhost:1",
            // #815 removed the re-check sweep; a host env file may still set its old switch.
            "parkio.ai.vision.revalidation.enabled=true"
    })
    class ClaudeEnabled {

        @Autowired
        private ContentRiskClassifier classifier;

        @Autowired
        private VisionProviderClient providerClient;

        @Autowired
        private MeterRegistry meters;

        @Autowired
        private ApplicationContext context;

        @Test
        void visionClassifierBecomesPrimaryOnTheClaudeClient() {
            assertThat(classifier).isInstanceOf(VisionContentRiskClassifier.class);
            assertThat(providerClient.providerId()).isEqualTo("claude");
            assertThat(providerClient.modelId()).isEqualTo("claude-haiku-5-5");
        }

        /** The old switch binds to nothing: the context starts and no re-check job exists. */
        @Test
        void theRemovedRevalidationSwitchStartsNoRecheckJob() {
            assertThat(context.containsBean("visionRevalidationJob")).isFalse();
        }

        @Test
        void theSeriesTheVisionAlertsReadExist() {
            assertAlertSeries(meters, "claudeVision", "claude");
        }
    }

    /**
     * docker/prometheus/alerts.yml (group parkio-ai-vision) reads the breaker state gauge from the
     * resilience4j Micrometer binding and the provider-error counter from VisionMetrics.
     */
    static void assertAlertSeries(MeterRegistry meters, String breaker, String provider) {
        Gauge closed = meters.find("resilience4j.circuitbreaker.state")
                .tags("name", breaker, "state", "closed")
                .gauge();
        assertThat(closed).as("resilience4j.circuitbreaker.state for " + breaker).isNotNull();
        assertThat(closed.value()).isEqualTo(1.0);
        for (String errorType : new String[] {"authentication_error", "billing_error", "other"}) {
            assertThat(meters.find("parkio.ai.vision.provider.errors")
                    .tags("provider", provider, "category", "http_4xx", "error_type", errorType)
                    .counter()).as(errorType).isNotNull();
        }
    }
}
