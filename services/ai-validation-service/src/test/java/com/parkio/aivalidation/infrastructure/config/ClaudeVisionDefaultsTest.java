package com.parkio.aivalidation.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.aivalidation.infrastructure.messaging.AiValidationKafkaConsumerConfig;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.core.io.FileSystemResource;

/**
 * Claude provider defaults, and the revalidation kill switch, must agree in three places: the
 * Java defaults, the production {@code application.yml}, and the Compose passthrough, whose own
 * {@code :-default} wins over the application.yml default in production (#523/#577). The files
 * are read from disk on purpose: {@code src/test/resources} carries its own
 * {@code application.yml}, which shadows the production one in every test JVM.
 */
class ClaudeVisionDefaultsTest {

    static final Path ROOT = Path.of("").toAbsolutePath();
    static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();

    @Test
    void javaDefaultsMatchTheApplicationYamlDefaults() {
        VisionProperties.Claude yaml = bind("parkio.ai.vision.claude", VisionProperties.Claude.class, Map.of());
        VisionProperties.Claude java = new VisionProperties().getClaude();

        assertThat(yaml.getApiKey()).isEmpty();
        assertThat(java.getApiKey()).isEmpty();
        assertThat(yaml.getModel()).isEqualTo(java.getModel()).isEqualTo("claude-haiku-5-5");
        assertThat(yaml.getBaseUrl()).isEqualTo(java.getBaseUrl()).isEqualTo("https://api.anthropic.com");
        assertThat(yaml.getConnectTimeout()).isEqualTo(java.getConnectTimeout()).isEqualTo(Duration.ofSeconds(3));
        assertThat(yaml.getRequestTimeout()).isEqualTo(java.getRequestTimeout()).isEqualTo(Duration.ofSeconds(20));
        assertThat(yaml.getMaxTokens()).isEqualTo(java.getMaxTokens()).isEqualTo(2048);
        assertThat(yaml.getEffort()).isEqualTo(java.getEffort()).isEqualTo("low");
        assertThat(yaml.getMaxRetries()).isEqualTo(java.getMaxRetries()).isEqualTo(1);
        assertThat(yaml.getMaxRetryDelay()).isEqualTo(java.getMaxRetryDelay()).isEqualTo(Duration.ofSeconds(2));
    }

    @Test
    void providerDefaultStaysHeuristic() {
        assertThat(bind("parkio.ai.vision", VisionProperties.class, Map.of()).getProvider()).isEqualTo("heuristic");
        assertThat(new VisionProperties().getProvider()).isEqualTo("heuristic");
    }

    @Test
    void environmentVariablesOverrideTheApplicationYamlDefaults() {
        VisionProperties.Claude claude = bind("parkio.ai.vision.claude", VisionProperties.Claude.class, Map.of(
                "PARKIO_AI_VISION_CLAUDE_API_KEY", "test-key",
                "PARKIO_AI_VISION_CLAUDE_MODEL", "claude-test-model",
                "PARKIO_AI_VISION_CLAUDE_EFFORT", "medium",
                "PARKIO_AI_VISION_CLAUDE_MAX_TOKENS", "4096",
                "PARKIO_AI_VISION_CLAUDE_REQUEST_TIMEOUT", "25s"));

        assertThat(claude.getApiKey()).isEqualTo("test-key");
        assertThat(claude.getModel()).isEqualTo("claude-test-model");
        assertThat(claude.getEffort()).isEqualTo("medium");
        assertThat(claude.getMaxTokens()).isEqualTo(4096);
        assertThat(claude.getRequestTimeout()).isEqualTo(Duration.ofSeconds(25));
    }

    @Test
    void composePassesTheSameDefaults() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_AI_VISION_CLAUDE_"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_AI_VISION_CLAUDE_API_KEY: ${PARKIO_AI_VISION_CLAUDE_API_KEY:-}",
                "PARKIO_AI_VISION_CLAUDE_MODEL: ${PARKIO_AI_VISION_CLAUDE_MODEL:-claude-haiku-5-5}",
                "PARKIO_AI_VISION_CLAUDE_EFFORT: ${PARKIO_AI_VISION_CLAUDE_EFFORT:-low}",
                "PARKIO_AI_VISION_CLAUDE_MAX_TOKENS: ${PARKIO_AI_VISION_CLAUDE_MAX_TOKENS:-2048}");
    }

    /** The re-check sweep is off by default everywhere, and Compose passes the switch through. */
    @Test
    void revalidationIsOffByDefaultInJavaApplicationYamlAndCompose() throws Exception {
        String prefix = "parkio.ai.vision.revalidation";
        assertThat(bind(prefix, VisionProperties.Revalidation.class, Map.of()).isEnabled())
                .isEqualTo(new VisionProperties().getRevalidation().isEnabled())
                .isFalse();
        assertThat(bind(prefix, VisionProperties.Revalidation.class,
                Map.of("PARKIO_AI_VISION_REVALIDATION_ENABLED", "true")).isEnabled()).isTrue();

        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_AI_VISION_REVALIDATION_"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_AI_VISION_REVALIDATION_ENABLED: ${PARKIO_AI_VISION_REVALIDATION_ENABLED:-false}");
    }

    /**
     * One Kafka record can wait for the media fetch plus every provider attempt and the
     * retry pauses. That must stay within the modeled worst case the poll-interval guard
     * uses, for both providers.
     */
    @Test
    void worstCaseRecordFitsTheKafkaPollModel() {
        VisionProperties.MediaClient media =
                bind("parkio.ai.vision.media-client", VisionProperties.MediaClient.class, Map.of());
        Duration mediaFetch = media.getConnectTimeout().plus(media.getReadTimeout());

        VisionProperties.Claude claude = bind("parkio.ai.vision.claude", VisionProperties.Claude.class, Map.of());
        Duration claudeWorst = mediaFetch
                .plus(claude.getRequestTimeout().multipliedBy(claude.getMaxRetries() + 1L))
                .plus(claude.getMaxRetryDelay().multipliedBy(claude.getMaxRetries()));

        VisionProperties.Gemini gemini = bind("parkio.ai.vision.gemini", VisionProperties.Gemini.class, Map.of());
        Duration geminiWorst = mediaFetch
                .plus(gemini.getConnectTimeout().plus(gemini.getReadTimeout())
                        .multipliedBy(gemini.getMaxRetries() + 1L))
                .plus(gemini.getMaxRetryDelay().multipliedBy(gemini.getMaxRetries()));

        Duration modeled = Duration.ofMillis(AiValidationKafkaConsumerConfig.MODELED_WORST_CASE_RECORD_MS);
        assertThat(claudeWorst).isLessThanOrEqualTo(modeled);
        assertThat(geminiWorst).isLessThanOrEqualTo(modeled);
    }

    /**
     * Binds {@code prefix} from the production application.yml with {@code environment} as
     * the environment variables on top; the test JVM's own environment and system
     * properties are left out.
     */
    static <T> T bind(String prefix, Class<T> type, Map<String, Object> environment) {
        StandardEnvironment env = new StandardEnvironment();
        MutablePropertySources sources = env.getPropertySources();
        sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
        sources.addFirst(new SystemEnvironmentPropertySource("environment", environment));
        try {
            new YamlPropertySourceLoader().load("application", new FileSystemResource(APPLICATION_YAML))
                    .forEach(sources::addLast);
        } catch (Exception ex) {
            throw new IllegalStateException("could not parse " + APPLICATION_YAML, ex);
        }
        return Binder.get(env).bind(prefix, type).get();
    }
}
