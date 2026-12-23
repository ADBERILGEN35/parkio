package com.parkio.gateway.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.cloud.gateway.config.GatewayProperties;
import org.springframework.cloud.gateway.route.RouteDefinition;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.FileSystemResource;

class GatewayDownstreamTimeoutGovernanceTest {

    private static final String VISION = "parkio.ai.vision.";

    @Test
    void globalDownstreamHttpClientTimeoutsAreConfigured() throws Exception {
        String yaml = Files.readString(resolve("services/gateway-service/src/main/resources/application.yml"), StandardCharsets.UTF_8);
        assertThat(yaml).contains("httpclient:");
        assertThat(yaml).contains("PARKIO_GATEWAY_DOWNSTREAM_CONNECT_TIMEOUT:2000");
        assertThat(yaml).contains("PARKIO_GATEWAY_DOWNSTREAM_RESPONSE_TIMEOUT:30s");
        assertThat(yaml).contains("PARKIO_USER_STATUS_TIMEOUT:PT2S");
        assertThat(yaml).contains("PARKIO_SESSION_EPOCH_TIMEOUT:PT2S");
    }

    /** The apps wait 120 s for a photo upload. */
    @Test
    void photoUploadRouteHasItsOwnResponseTimeout() throws Exception {
        String yaml = Files.readString(resolve("services/gateway-service/src/main/resources/application.yml"), StandardCharsets.UTF_8);
        assertThat(yaml).containsOnlyOnce("response-timeout: ${PARKIO_GATEWAY_MEDIA_RESPONSE_TIMEOUT:120s}");
    }

    /**
     * A moderator's photo check answers only when it is finished and stored. The route waits longer than the
     * service can take: the photo and its metadata from media-service, every attempt at the provider and the
     * waits between them.
     */
    @Test
    void photoCheckRouteWaitsLongerThanTheServiceCanTake() throws Exception {
        Binder service = binder("services/ai-validation-service/src/main/resources/application.yml");
        Duration media = duration(service, "media-client.connect-timeout")
                .plus(duration(service, "media-client.read-timeout")).multipliedBy(2);
        Duration claude = attempts(service, "claude", duration(service, "claude.request-timeout"));
        Duration gemini = attempts(service, "gemini", duration(service, "gemini.connect-timeout")
                .plus(duration(service, "gemini.read-timeout")));

        GatewayProperties gateway = binder("services/gateway-service/src/main/resources/application.yml")
                .bind("spring.cloud.gateway.server.webflux", GatewayProperties.class).get();
        new RouteResponseTimeoutMetadata().postProcessAfterInitialization(gateway, "gatewayProperties");
        RouteDefinition route = gateway.getRoutes().stream()
                .filter(candidate -> candidate.getId().equals("ai-validation-service")).findFirst().orElseThrow();

        assertThat(route.getMetadata()).containsKey("response-timeout");
        Duration routeTimeout = Duration.ofMillis((Long) route.getMetadata().get("response-timeout"));
        assertThat(routeTimeout).isGreaterThan(media.plus(claude)).isGreaterThan(media.plus(gemini));
    }

    private static Duration attempts(Binder service, String provider, Duration oneAttempt) {
        int retries = service.bind(VISION + provider + ".max-retries", Integer.class).get();
        return oneAttempt.multipliedBy(retries + 1L)
                .plus(duration(service, provider + ".max-retry-delay").multipliedBy(retries));
    }

    private static Duration duration(Binder service, String key) {
        return service.bind(VISION + key, Duration.class).get();
    }

    private static Binder binder(String relative) throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        new YamlPropertySourceLoader().load(relative, new FileSystemResource(resolve(relative)))
                .forEach(environment.getPropertySources()::addLast);
        return Binder.get(environment);
    }

    private static Path resolve(String relative) {
        Path cwd = Path.of("").toAbsolutePath();
        Path direct = cwd.resolve(relative);
        if (Files.exists(direct)) {
            return direct;
        }
        Path nested = cwd.resolve("../../" + relative.replace("/", java.io.File.separator)).normalize();
        if (Files.exists(nested)) {
            return nested;
        }
        throw new IllegalStateException("Cannot resolve " + relative + " from " + cwd);
    }
}