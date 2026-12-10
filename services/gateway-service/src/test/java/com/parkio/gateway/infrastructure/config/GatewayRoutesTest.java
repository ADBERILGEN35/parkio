package com.parkio.gateway.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gateway.infrastructure.security.PublicEndpoints;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cloud.gateway.config.HttpClientProperties;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.cloud.gateway.route.Route;
import org.springframework.cloud.gateway.route.RouteDefinition;
import org.springframework.cloud.gateway.route.RouteDefinitionLocator;
import org.springframework.cloud.gateway.route.RouteLocator;
import org.springframework.http.HttpMethod;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.test.context.ActiveProfiles;
import reactor.core.publisher.Mono;

/**
 * Verifies the edge route table is complete — every backend service, including the
 * previously-unrouted analytics and ai-validation services, is reachable through the
 * gateway — and that those new routes are protected (not on the public allow-list).
 *
 * <p>Booting the full context here also exercises the rate-limit wiring: each route's
 * {@code RequestRateLimiter} filter resolves the {@code userOrIpKeyResolver} bean and
 * the auto-configured Redis rate limiter without error.
 */
@SpringBootTest
@ActiveProfiles("test")
class GatewayRoutesTest {

    private final PublicEndpoints publicEndpoints = new PublicEndpoints(new GatewayPublicSurfaceProperties());

    @Autowired
    private RouteDefinitionLocator routeDefinitionLocator;

    @Autowired
    private RouteLocator routeLocator;

    @Autowired
    private RedisRateLimiter redisRateLimiter;

    @Autowired
    private HttpClientProperties httpClientProperties;

    @Test
    void analyticsAndAiValidationRoutesAreRegistered() {
        List<String> routeIds =
                routeDefinitionLocator.getRouteDefinitions().map(RouteDefinition::getId).collectList().block();

        assertThat(routeIds)
                .contains("analytics-service", "ai-validation-service")
                // the geocoding route (parking-service behind a dedicated path + RL tier)
                .contains("geocoding-service")
                .contains("account-erasure")
                .contains("public-explore")
                .contains("public-geocoding")
                // and the previously-wired routes are still present
                .contains("auth-service", "user-service", "places-service", "parking-service", "media-service",
                        "gamification-service", "notification-service", "moderation-service");
    }

    @Test
    void publicExploreRouteIsExactGetOnlyAndRateLimitedAtOnePerSecondBurstFive() {
        RouteDefinition route = routeDefinitionLocator.getRouteDefinitions()
                .filter(candidate -> "public-explore".equals(candidate.getId()))
                .blockFirst();

        assertThat(route).isNotNull();
        assertThat(route.getPredicates().stream().filter(predicate -> "Method".equals(predicate.getName())))
                .singleElement()
                .satisfies(predicate -> assertThat(predicate.getArgs()).containsValue("GET"));
        assertThat(route.getPredicates().stream().filter(predicate -> "Path".equals(predicate.getName())))
                .singleElement()
                .satisfies(predicate -> assertThat(predicate.getArgs().values())
                        .containsExactly("/api/v1/public/explore/facilities"));
        assertThat(route.getFilters()).singleElement().satisfies(filter -> {
            assertThat(filter.getName()).isEqualTo("RequestRateLimiter");
            // Spring Cloud Gateway 5 keeps the configured key case (4.x lower-cased it).
            assertThat(filter.getArgs()).containsEntry("redis-rate-limiter.replenishRate", "1")
                    .containsEntry("redis-rate-limiter.burstCapacity", "5")
                    .containsValue("#{@publicExploreIpKeyResolver}");
        });
        assertEffectiveRateLimit("public-explore", 1, 5);
    }

    @Test
    void publicExploreAnonymousRulesAreFlaggedAndGetOnly() {
        GatewayPublicSurfaceProperties enabled = new GatewayPublicSurfaceProperties();
        enabled.setPublicExploreEnabled(true);
        PublicEndpoints endpoints = new PublicEndpoints(enabled);

        assertThat(endpoints.isPublic(MockServerHttpRequest.get("/api/v1/public/explore/facilities").build()))
                .isTrue();
        // Detail path is intentionally NOT anonymous-public (R6 membership gate).
        assertThat(endpoints.isPublic(MockServerHttpRequest.get(
                "/api/v1/public/explore/facilities/00000000-0000-0000-0000-000000000001").build()))
                .isFalse();
        for (HttpMethod method : List.of(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE)) {
            assertThat(endpoints.isPublic(MockServerHttpRequest
                    .method(method, "/api/v1/public/explore/facilities").build())).isFalse();
        }
        assertThat(endpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/public/explore/facilities/not-a-uuid/extra").build())).isFalse();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/public/explore/facilities").build())).isFalse();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/parking/facilities/nearby").build())).isFalse();
    }

    @Test
    void publicGeocodingRouteIsExactGetOnlyAndRateLimitedAtOnePerSecondBurstFive() {
        RouteDefinition route = routeDefinitionLocator.getRouteDefinitions()
                .filter(candidate -> "public-geocoding".equals(candidate.getId()))
                .blockFirst();

        assertThat(route).isNotNull();
        assertThat(route.getPredicates().stream().filter(predicate -> "Method".equals(predicate.getName())))
                .singleElement()
                .satisfies(predicate -> assertThat(predicate.getArgs()).containsValue("GET"));
        assertThat(route.getPredicates().stream().filter(predicate -> "Path".equals(predicate.getName())))
                .singleElement()
                .satisfies(predicate -> assertThat(predicate.getArgs().values())
                        .containsExactly("/api/v1/public/geocoding/search"));
        assertThat(route.getFilters()).singleElement().satisfies(filter -> {
            assertThat(filter.getName()).isEqualTo("RequestRateLimiter");
            // Spring Cloud Gateway 5 keeps the configured key case (4.x lower-cased it).
            assertThat(filter.getArgs()).containsEntry("redis-rate-limiter.replenishRate", "1")
                    .containsEntry("redis-rate-limiter.burstCapacity", "5")
                    .containsValue("#{@publicGeocodingIpKeyResolver}");
        });
        assertEffectiveRateLimit("public-geocoding", 1, 5);
    }

    /** Building the routes binds each RequestRateLimiter's args into the rate limiter's per-route config. */
    private void assertEffectiveRateLimit(String routeId, int replenishRate, int burstCapacity) {
        routeLocator.getRoutes().collectList().block();
        RedisRateLimiter.Config config = redisRateLimiter.getConfig().get(routeId);
        assertThat(config).isNotNull();
        assertThat(config.getReplenishRate()).isEqualTo(replenishRate);
        assertThat(config.getBurstCapacity()).isEqualTo(burstCapacity);
    }

    @Test
    void publicGeocodingAnonymousRulesAreFlaggedAndGetOnly() {
        GatewayPublicSurfaceProperties enabled = new GatewayPublicSurfaceProperties();
        enabled.setPublicExploreEnabled(true);
        PublicEndpoints endpoints = new PublicEndpoints(enabled);

        assertThat(endpoints.isPublic(MockServerHttpRequest.get("/api/v1/public/geocoding/search").build()))
                .isTrue();
        for (HttpMethod method : List.of(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE)) {
            assertThat(endpoints.isPublic(MockServerHttpRequest
                    .method(method, "/api/v1/public/geocoding/search").build())).isFalse();
        }
        assertThat(endpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/public/geocoding/search/extra").build())).isFalse();
        assertThat(endpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/public/geocoding").build())).isFalse();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/public/geocoding/search").build())).isFalse();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/geocoding/search").build())).isFalse();
    }

    @Test
    void registrationModeBootstrapIsPublicReadOnly() {
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/auth/registration-mode").build())).isTrue();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .post("/api/v1/auth/registration-mode").build())).isFalse();
    }

    @Test
    void csrfTokenHandOutIsPublicReadOnly() {
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/auth/csrf").build())).isTrue();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .post("/api/v1/auth/csrf").build())).isFalse();
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest
                .get("/api/v1/auth/me").build())).isFalse();
    }

    @Test
    void existingPrivateProductAndOperatorSurfacesRemainAuthenticated() {
        for (var request : List.of(
                MockServerHttpRequest.get("/api/v1/parking/spots").build(),
                MockServerHttpRequest.get("/api/v1/parking/facilities/nearby").build(),
                MockServerHttpRequest.get("/api/v1/places/favourites/parking").build(),
                MockServerHttpRequest.get("/api/v1/users/me").build(),
                MockServerHttpRequest.get("/api/v1/parking/sessions/current").build(),
                MockServerHttpRequest.post("/api/v1/parking/recommendations").build(),
                MockServerHttpRequest.get("/api/v1/admin/dashboard").build(),
                MockServerHttpRequest.post("/api/v1/parking/municipal/sync").build(),
                MockServerHttpRequest.post("/api/v1/admin/invites").build())) {
            assertThat(publicEndpoints.isPublic(request)).isFalse();
        }
    }

    /**
     * The unread count and "mark all read" reach notification-service through the same route, and so rate limit,
     * as the list.
     */
    @Test
    void ownNotificationEndpointsAreRoutedToNotificationServiceAndProtected() {
        for (MockServerHttpRequest request : List.of(
                MockServerHttpRequest.get("/api/v1/notifications/me").build(),
                MockServerHttpRequest.get("/api/v1/notifications/me/unread-count").build(),
                MockServerHttpRequest.method(HttpMethod.PATCH, "/api/v1/notifications/me/read-all").build())) {
            String call = request.getMethod() + " " + request.getPath();

            Route route = routeLocator.getRoutes()
                    .filterWhen(candidate -> candidate.getPredicate().apply(MockServerWebExchange.from(request)))
                    .blockFirst();

            assertThat(route).as(call).isNotNull();
            assertThat(route.getId()).as(call).isEqualTo("notification-service");
            assertThat(publicEndpoints.isPublic(request)).as(call).isFalse();
        }
    }

    @Test
    void placesRouteIsProtected() {
        MockServerHttpRequest request = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/places/saved").build();
        assertThat(publicEndpoints.isPublic(request)).isFalse();
    }

    @Test
    void favouritesRouteIsProtected() {
        MockServerHttpRequest parking = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/places/favourites/parking").build();
        MockServerHttpRequest destinations = MockServerHttpRequest
                .method(HttpMethod.POST, "/api/v1/places/favourites/destinations").build();
        assertThat(publicEndpoints.isPublic(parking)).isFalse();
        assertThat(publicEndpoints.isPublic(destinations)).isFalse();
    }

    @Test
    void recentsRouteIsProtected() {
        MockServerHttpRequest destinations = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/places/recents/destinations").build();
        MockServerHttpRequest parking = MockServerHttpRequest
                .method(HttpMethod.POST, "/api/v1/places/recents/parking").build();
        assertThat(publicEndpoints.isPublic(destinations)).isFalse();
        assertThat(publicEndpoints.isPublic(parking)).isFalse();
    }

    @Test
    void recommendationsRouteIsProtected() {
        MockServerHttpRequest request = MockServerHttpRequest
                .method(HttpMethod.POST, "/api/v1/parking/recommendations").build();
        assertThat(publicEndpoints.isPublic(request)).isFalse();
    }

    @Test
    void geocodingRouteIsProtected() {
        MockServerHttpRequest request = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/geocoding/search").build();
        assertThat(publicEndpoints.isPublic(request)).isFalse();
    }

    @Test
    void analyticsRouteIsProtected() {
        MockServerHttpRequest request = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/analytics/overview").build();
        assertThat(publicEndpoints.isPublic(request)).isFalse();
    }

    @Test
    void aiValidationRouteIsProtected() {
        MockServerHttpRequest manual = MockServerHttpRequest
                .method(HttpMethod.POST, "/api/v1/ai-validations/manual").build();
        MockServerHttpRequest lookup = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/ai-validations/media/abc").build();
        assertThat(publicEndpoints.isPublic(manual)).isFalse();
        assertThat(publicEndpoints.isPublic(lookup)).isFalse();
    }

    @Test
    void appealSessionAndResetLinkCheckArePublicPostsInTheAuthRateLimitTier() {
        for (String path : List.of("/api/v1/auth/appeal-session", "/api/v1/auth/reset-password/check")) {
            assertThat(publicEndpoints.isPublic(MockServerHttpRequest.post(path).build())).as(path).isTrue();
            assertThat(publicEndpoints.isPublic(MockServerHttpRequest.get(path).build())).as(path).isFalse();
            MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest.post(path).build());
            String routeId = routeLocator.getRoutes()
                    .concatMap(route -> Mono.from(route.getPredicate().apply(exchange))
                            .filter(Boolean::booleanValue)
                            .map(matched -> route.getId()))
                    .next()
                    .block();
            assertThat(routeId).as(path).isEqualTo("auth-service");
        }
        assertEffectiveRateLimit("auth-service", 5, 10);
    }

    /** The reset entries are exact paths: no other path below them is opened. */
    @Test
    void resetPasswordEntriesOpenNoOtherSubPath() {
        for (String path : List.of("/api/v1/auth/reset-password/other", "/api/v1/auth/reset-password/check/extra",
                "/api/v1/auth/reset-password/checks", "/api/v1/auth/appeal-session/extra")) {
            assertThat(publicEndpoints.isPublic(MockServerHttpRequest.post(path).build())).as(path).isFalse();
        }
        assertThat(publicEndpoints.isPublic(MockServerHttpRequest.post("/api/v1/auth/reset-password").build()))
                .isTrue();
    }

    /** Below the services' keep-alive timeout, so the gateway never reuses a connection they closed. */
    @Test
    void downstreamPoolDropsIdleConnectionsAfterTenSeconds() {
        assertThat(httpClientProperties.getPool().getMaxIdleTime()).isEqualTo(Duration.ofSeconds(10));
    }

    @Test
    void accountErasureRouteIsProtected() {
        MockServerHttpRequest delete = MockServerHttpRequest
                .method(HttpMethod.DELETE, "/api/v1/account").build();
        MockServerHttpRequest status = MockServerHttpRequest
                .method(HttpMethod.GET, "/api/v1/account/deletion-status").build();
        assertThat(publicEndpoints.isPublic(delete)).isFalse();
        assertThat(publicEndpoints.isPublic(status)).isFalse();
    }
}
