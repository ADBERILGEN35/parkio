package com.parkio.gateway.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.cloud.gateway.config.GatewayProperties;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.cloud.gateway.route.RouteDefinition;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.ClassPathResource;

/**
 * A route's response timeout may be written like the global one. The routing filter itself
 * takes a number of milliseconds and ignores anything else, which would leave the route on
 * the global timeout unnoticed.
 */
class RouteResponseTimeoutMetadataTest {

    private final RouteResponseTimeoutMetadata metadata = new RouteResponseTimeoutMetadata();

    @ParameterizedTest
    @CsvSource({"120s, 120000", "PT2M, 120000", "2m, 120000", "1500ms, 1500", "1500, 1500"})
    void durationBecomesTheMillisecondsTheRoutingFilterReads(String configured, long milliseconds) {
        GatewayProperties gateway = gatewayWith(route("media-service", Map.of("response-timeout", configured)));

        metadata.postProcessAfterInitialization(gateway, "gatewayProperties");

        assertThat(gateway.getRoutes().get(0).getMetadata()).containsEntry("response-timeout", milliseconds);
    }

    /**
     * Not a duration (an empty value without a route default included), or one the routing
     * filter would read as "no timeout": zero or below.
     */
    @ParameterizedTest
    @ValueSource(strings = {"two minutes", "", "0", "0s", "-1", "-30s"})
    void valueThatIsNotAUsableTimeoutStopsTheStart(String configured) {
        GatewayProperties gateway = gatewayWith(route("media-service", Map.of("response-timeout", configured)));

        assertThatThrownBy(() -> metadata.postProcessAfterInitialization(gateway, "gatewayProperties"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("media-service");
    }

    /**
     * Compose passes a variable that is set but empty as an empty string, which the placeholder
     * default does not replace: the route's own default applies, as if the variable were unset.
     */
    @ParameterizedTest
    @ValueSource(strings = {"", " "})
    void blankValueTakesTheRouteDefault(String configured) {
        GatewayProperties gateway = gatewayWith(route("media-service",
                Map.of("response-timeout", configured, "response-timeout-default", "120s")));

        metadata.postProcessAfterInitialization(gateway, "gatewayProperties");

        assertThat(gateway.getRoutes().get(0).getMetadata()).containsExactly(Map.entry("response-timeout", 120000L));
    }

    @Test
    void routeDefaultDoesNotReplaceAValueThatIsSet() {
        GatewayProperties gateway = gatewayWith(route("media-service",
                Map.of("response-timeout", "90s", "response-timeout-default", "120s")));

        metadata.postProcessAfterInitialization(gateway, "gatewayProperties");

        assertThat(gateway.getRoutes().get(0).getMetadata()).containsExactly(Map.entry("response-timeout", 90000L));
    }

    /** The shipped configuration, bound with the variable set but empty: the route keeps its own default. */
    @ParameterizedTest
    @CsvSource({"media-service, PARKIO_GATEWAY_MEDIA_RESPONSE_TIMEOUT, 120000",
            "ai-validation-service, PARKIO_GATEWAY_AI_VALIDATION_RESPONSE_TIMEOUT, 90000"})
    void emptyVariableGivesTheShippedRouteItsDefault(String routeId, String variable, long milliseconds)
            throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        new YamlPropertySourceLoader().load("application.yml", new ClassPathResource("application.yml"))
                .forEach(environment.getPropertySources()::addLast);
        environment.getPropertySources().addFirst(
                new MapPropertySource("empty-variable", Map.of(variable, "")));
        GatewayProperties gateway = Binder.get(environment)
                .bind("spring.cloud.gateway.server.webflux", GatewayProperties.class).get();

        metadata.postProcessAfterInitialization(gateway, "gatewayProperties");

        RouteDefinition shipped = gateway.getRoutes().stream()
                .filter(route -> route.getId().equals(routeId)).findFirst().orElseThrow();
        assertThat(shipped.getMetadata()).containsEntry("response-timeout", milliseconds);
    }

    @Test
    void routeWithoutATimeoutAndOtherBeansAreLeftAlone() {
        GatewayProperties gateway = gatewayWith(route("auth-service", Map.of("other", "120s")));
        Object otherBean = new Object();

        assertThat(metadata.postProcessAfterInitialization(gateway, "gatewayProperties")).isSameAs(gateway);
        assertThat(metadata.postProcessAfterInitialization(otherBean, "other")).isSameAs(otherBean);

        assertThat(gateway.getRoutes().get(0).getMetadata()).containsExactly(Map.entry("other", "120s"));
    }

    private static GatewayProperties gatewayWith(RouteDefinition route) {
        GatewayProperties gateway = new GatewayProperties();
        gateway.setRoutes(List.of(route));
        return gateway;
    }

    private static RouteDefinition route(String id, Map<String, Object> metadata) {
        RouteDefinition route = new RouteDefinition();
        route.setId(id);
        route.setMetadata(metadata);
        return route;
    }
}
