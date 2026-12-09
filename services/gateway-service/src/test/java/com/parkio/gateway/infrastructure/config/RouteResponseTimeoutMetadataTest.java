package com.parkio.gateway.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.cloud.gateway.config.GatewayProperties;
import org.springframework.cloud.gateway.route.RouteDefinition;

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
     * Not a duration (an empty value included), or one the routing filter would read as "no
     * timeout": zero or below.
     */
    @ParameterizedTest
    @ValueSource(strings = {"two minutes", "", "0", "0s", "-1", "-30s"})
    void valueThatIsNotAUsableTimeoutStopsTheStart(String configured) {
        GatewayProperties gateway = gatewayWith(route("media-service", Map.of("response-timeout", configured)));

        assertThatThrownBy(() -> metadata.postProcessAfterInitialization(gateway, "gatewayProperties"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("media-service");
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
