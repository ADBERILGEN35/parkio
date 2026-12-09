package com.parkio.aivalidation.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.aivalidation.application.port.AiValidationResultRepository;
import com.parkio.aivalidation.domain.ContentRiskClassifier;
import com.parkio.aivalidation.infrastructure.vision.VisionContentRiskClassifier;
import com.parkio.aivalidation.infrastructure.vision.VisionProviderClient;
import com.parkio.aivalidation.infrastructure.vision.VisionProviderHealthIndicator;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.Status;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.client.RestClient;

/**
 * Provider selection for {@code parkio.ai.vision.provider}: {@code claude} and
 * {@code gemini} each wire their own client, circuit breaker and health indicator; a missing
 * key fails startup for either; {@code heuristic} wires none.
 * The provider base URLs point at a closed local port, so no call can leave the machine.
 */
class VisionProviderSelectionTest {

    @Configuration(proxyBeanMethods = false)
    @EnableConfigurationProperties(VisionProperties.class)
    static class Properties {
    }

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withUserConfiguration(Properties.class, VisionProviderGuard.class, VisionClassifierConfig.class,
                    VisionProviderHealthIndicator.class)
            .withBean(ObjectMapper.class, ObjectMapper::new)
            .withBean(RestClient.Builder.class, RestClient::builder)
            .withBean(CircuitBreakerRegistry.class, CircuitBreakerRegistry::ofDefaults)
            .withBean(MeterRegistry.class, SimpleMeterRegistry::new)
            .withBean(Clock.class, Clock::systemUTC)
            .withBean(AiValidationResultRepository.class, () -> mock(AiValidationResultRepository.class))
            .withPropertyValues(
                    "parkio.gateway.internal-secret=test-internal-secret",
                    "parkio.ai.vision.media-client.base-url=http://localhost:1",
                    "parkio.ai.vision.claude.base-url=http://localhost:1",
                    "parkio.ai.vision.gemini.base-url=http://localhost:1");

    @Test
    void claudeWiresTheClaudeClientBreakerAndHealthIndicator() {
        runner.withPropertyValues(
                        "parkio.ai.vision.provider=claude",
                        "parkio.ai.vision.claude.api-key=test-key")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    VisionProviderClient client = context.getBean(VisionProviderClient.class);
                    assertThat(client.providerId()).isEqualTo("claude");
                    assertThat(client.modelId()).isEqualTo("claude-haiku-5-5");
                    assertThat(client.modelVersion()).isEqualTo("claude-haiku-5-5");
                    assertThat(context.getBean(ContentRiskClassifier.class))
                            .isInstanceOf(VisionContentRiskClassifier.class);
                    CircuitBreakerRegistry breakers = context.getBean(CircuitBreakerRegistry.class);
                    assertThat(breakers.find("claudeVision")).isPresent();
                    assertThat(breakers.find("geminiVision")).isEmpty();

                    Health health = context.getBean(VisionProviderHealthIndicator.class).health();
                    assertThat(health.getStatus()).isEqualTo(Status.UP);
                    assertThat(health.getDetails())
                            .containsEntry("providerId", "claude")
                            .containsEntry("providerConfigured", true)
                            .containsEntry("modelConfigured", "claude-haiku-5-5");
                    assertThat(health.getDetails().toString()).doesNotContain("test-key");
                });
    }

    @Test
    void claudeWithoutKeyFailsStartupLikeGemini() {
        runner.withPropertyValues("parkio.ai.vision.provider=claude")
                .run(context -> {
                    assertThat(context).hasFailed();
                    assertThat(context.getStartupFailure()).rootCause()
                            .isInstanceOf(IllegalStateException.class)
                            .hasMessageContaining("parkio.ai.vision.claude.api-key is required");
                });
        runner.withPropertyValues("parkio.ai.vision.provider=gemini")
                .run(context -> {
                    assertThat(context).hasFailed();
                    assertThat(context.getStartupFailure()).rootCause()
                            .isInstanceOf(IllegalStateException.class)
                            .hasMessageContaining("parkio.ai.vision.gemini.api-key is required");
                });
    }

    @Test
    void aGeminiKeyDoesNotSatisfyTheClaudeProvider() {
        runner.withPropertyValues(
                        "parkio.ai.vision.provider=claude",
                        "parkio.ai.vision.gemini.api-key=test-key")
                .run(context -> assertThat(context).hasFailed());
    }

    @Test
    void claudeWithAnUnknownEffortFailsStartup() {
        runner.withPropertyValues(
                        "parkio.ai.vision.provider=claude",
                        "parkio.ai.vision.claude.api-key=test-key",
                        "parkio.ai.vision.claude.effort=extreme")
                .run(context -> {
                    assertThat(context).hasFailed();
                    assertThat(context.getStartupFailure()).rootCause()
                            .hasMessageContaining("parkio.ai.vision.claude.effort");
                });
    }

    @Test
    void geminiKeepsItsOwnClientAndBreaker() {
        runner.withPropertyValues(
                        "parkio.ai.vision.provider=gemini",
                        "parkio.ai.vision.gemini.api-key=test-key")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context.getBean(VisionProviderClient.class).providerId()).isEqualTo("gemini");
                    CircuitBreakerRegistry breakers = context.getBean(CircuitBreakerRegistry.class);
                    assertThat(breakers.find("geminiVision")).isPresent();
                    assertThat(breakers.find("claudeVision")).isEmpty();
                    assertThat(context.getBean(VisionProviderHealthIndicator.class).health().getDetails())
                            .containsEntry("providerId", "gemini")
                            .containsEntry("providerConfigured", true);
                });
    }

    @Test
    void heuristicAndUnsetProvidersWireNoVisionBeansButReportTheProvider() {
        runner.withPropertyValues("parkio.ai.vision.provider=heuristic")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).doesNotHaveBean(VisionProviderClient.class);
                    assertThat(context).doesNotHaveBean(VisionProviderHealthIndicator.class);
                    assertThat(activeProviderGauge(context, "heuristic")).isEqualTo(1.0);
                });
        runner.run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(context).doesNotHaveBean(VisionProviderClient.class);
            assertThat(activeProviderGauge(context, "heuristic")).isEqualTo(1.0);
        });
    }

    @Test
    void aRealProviderIsReportedByTheSameGauge() {
        runner.withPropertyValues(
                        "parkio.ai.vision.provider=claude",
                        "parkio.ai.vision.claude.api-key=test-key")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(activeProviderGauge(context, "claude")).isEqualTo(1.0);
                });
    }

    @Test
    void anUnknownProviderFailsStartupAndNamesTheValue() {
        for (String provider : new String[] {"openai", "claud", "anthropic"}) {
            runner.withPropertyValues("parkio.ai.vision.provider=" + provider)
                    .run(context -> {
                        assertThat(context).hasFailed();
                        assertThat(context.getStartupFailure()).rootCause()
                                .isInstanceOf(IllegalStateException.class)
                                .hasMessageContaining("parkio.ai.vision.provider")
                                .hasMessageContaining(provider)
                                .hasMessageContaining("heuristic, gemini, claude");
                    });
        }
    }

    @Test
    void aProviderWithSurroundingSpacesFailsStartupInsteadOfRunningThePlaceholder() {
        // The provider condition compares the raw value, so " claude" would wire no vision beans.
        for (String provider : new String[] {" claude", "claude ", "gemini	"}) {
            assertThatThrownBy(() -> VisionProviderGuard.activeProvider(provider))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("parkio.ai.vision.provider")
                    .hasMessageContaining("heuristic, gemini, claude");
        }
        assertThat(VisionProviderGuard.activeProvider("Claude")).isEqualTo("claude");
        assertThat(VisionProviderGuard.activeProvider(null)).isEqualTo("heuristic");
        assertThat(VisionProviderGuard.activeProvider("")).isEqualTo("heuristic");
    }

    private static double activeProviderGauge(
            org.springframework.boot.test.context.assertj.AssertableApplicationContext context, String provider) {
        io.micrometer.core.instrument.Gauge gauge = context.getBean(MeterRegistry.class)
                .find("parkio.ai.vision.provider.info").tag("provider", provider).gauge();
        assertThat(gauge).as("provider gauge for %s", provider).isNotNull();
        return gauge.value();
    }
}
