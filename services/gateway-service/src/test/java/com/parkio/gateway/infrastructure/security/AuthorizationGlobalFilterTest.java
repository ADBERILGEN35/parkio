package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.PathContainer;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Edge role-gating: privileged routes require MODERATOR/ADMIN; user-facing moderation
 * endpoints admit any authenticated user. The filter reads the
 * trusted {@code X-User-Roles} header injected by {@link AuthenticationGlobalFilter}.
 */
class AuthorizationGlobalFilterTest {

    private final AuthorizationGlobalFilter filter = new AuthorizationGlobalFilter(
            new RouteAuthorizationRules(),
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(),
                    Clock.fixed(Instant.parse("2026-06-07T00:00:00Z"), ZoneOffset.UTC)));

    @Test
    void normalUserCannotAccessAnalytics() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/analytics/overview", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void moderatorCannotAccessPlatformAnalytics() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/analytics/overview", "USER,MODERATOR");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void adminCanAccessPlatformAnalytics() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/analytics/daily", "ADMIN");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void waitlistExportIsAdminOnly() {
        CapturingChain moderatorChain = new CapturingChain();
        ServerWebExchange moderator = exchange(HttpMethod.GET, "/api/v1/waitlist/export", "MODERATOR");

        filter.filter(moderator, moderatorChain).block();

        assertThat(moderatorChain.wasInvoked()).isFalse();
        assertThat(moderator.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        CapturingChain adminChain = new CapturingChain();
        ServerWebExchange admin = exchange(HttpMethod.GET, "/api/v1/waitlist/export", "ADMIN");

        filter.filter(admin, adminChain).block();

        assertThat(adminChain.wasInvoked()).isTrue();
    }

    @Test
    void waitlistAdminVisibilityIsAdminOnly() {
        CapturingChain userChain = new CapturingChain();
        ServerWebExchange user = exchange(HttpMethod.GET, "/api/v1/waitlist/admin", "USER");
        filter.filter(user, userChain).block();
        assertThat(userChain.wasInvoked()).isFalse();
        assertThat(user.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        CapturingChain moderatorChain = new CapturingChain();
        ServerWebExchange moderator = exchange(HttpMethod.GET, "/api/v1/waitlist/admin/summary", "MODERATOR");
        filter.filter(moderator, moderatorChain).block();
        assertThat(moderatorChain.wasInvoked()).isFalse();
        assertThat(moderator.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        CapturingChain adminChain = new CapturingChain();
        ServerWebExchange admin = exchange(HttpMethod.GET, "/api/v1/waitlist/admin", "ADMIN");
        filter.filter(admin, adminChain).block();
        assertThat(adminChain.wasInvoked()).isTrue();

        CapturingChain superChain = new CapturingChain();
        ServerWebExchange superAdmin = exchange(HttpMethod.GET, "/api/v1/waitlist/admin/summary", "SUPER_ADMIN");
        filter.filter(superAdmin, superChain).block();
        assertThat(superChain.wasInvoked()).isTrue();

        CapturingChain exportSuper = new CapturingChain();
        filter.filter(exchange(HttpMethod.GET, "/api/v1/waitlist/export", "SUPER_ADMIN"), exportSuper).block();
        assertThat(exportSuper.wasInvoked()).isTrue();
    }

    @Test
    void normalUserCannotAccessAdminApi() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/admin/dashboard", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void moderatorCannotAccessAdminApi() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/admin/users", "MODERATOR");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void adminAndSuperAdminCanAccessAdminApi() {
        CapturingChain adminChain = new CapturingChain();
        filter.filter(exchange(HttpMethod.GET, "/api/v1/admin/dashboard", "ADMIN"), adminChain).block();
        assertThat(adminChain.wasInvoked()).isTrue();

        CapturingChain superChain = new CapturingChain();
        filter.filter(exchange(HttpMethod.GET, "/api/v1/admin/dashboard", "SUPER_ADMIN"), superChain).block();
        assertThat(superChain.wasInvoked()).isTrue();
    }

    @Test
    void userCanReadTheirOwnAnalytics() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/analytics/users/abc", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void normalUserCannotForceManualAiValidation() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.POST, "/api/v1/ai-validations/manual", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void moderatorCanForceManualAiValidation() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.POST, "/api/v1/ai-validations/manual", "MODERATOR");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void normalUserCannotReadAiValidationLookup() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/ai-validations/media/abc", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void moderatorCanReadAiValidationLookup() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/ai-validations/media/abc", "MODERATOR");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void normalUserCannotAccessModerationCases() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/moderation/cases", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void moderatorCanAccessModerationCases() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/moderation/cases", "MODERATOR");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void userFacingReportEndpointIsOpenToAuthenticatedUser() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.POST, "/api/v1/moderation/reports", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void userFacingAppealEndpointIsOpenToAuthenticatedUser() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.POST, "/api/v1/moderation/appeals", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void casesAboutTheCallerAreOpenToAuthenticatedUser() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/moderation/cases/me", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    @Test
    void normalUserStillCannotReadOrResolveACaseById() {
        String caseId = "00000000-0000-0000-0000-000000000001";
        for (ServerWebExchange exchange : new ServerWebExchange[] {
                exchange(HttpMethod.GET, "/api/v1/moderation/cases/" + caseId, "USER"),
                exchange(HttpMethod.POST, "/api/v1/moderation/cases/me", "USER"),
                exchange(HttpMethod.POST, "/api/v1/moderation/cases/" + caseId + "/resolve", "USER")}) {
            CapturingChain chain = new CapturingChain();

            filter.filter(exchange, chain).block();

            assertThat(chain.wasInvoked()).isFalse();
            assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        }
    }

    @Test
    void spotReviewQueueAndItsDecisionsAreForModeratorsOnly() {
        String spotId = "00000000-0000-0000-0000-000000000002";
        for (ServerWebExchange exchange : new ServerWebExchange[] {
                exchange(HttpMethod.GET, "/api/v1/parking/review-queue", "USER"),
                exchange(HttpMethod.POST, "/api/v1/moderation/spot-reviews/" + spotId + "/decision", "USER")}) {
            CapturingChain chain = new CapturingChain();

            filter.filter(exchange, chain).block();

            assertThat(chain.wasInvoked()).isFalse();
            assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        }
        for (ServerWebExchange exchange : new ServerWebExchange[] {
                exchange(HttpMethod.GET, "/api/v1/parking/review-queue", "MODERATOR"),
                exchange(HttpMethod.POST, "/api/v1/moderation/spot-reviews/" + spotId + "/decision", "ADMIN")}) {
            CapturingChain chain = new CapturingChain();

            filter.filter(exchange, chain).block();

            assertThat(chain.wasInvoked()).isTrue();
        }
    }

    @Test
    void unprivilegedRouteWithoutAnyRuleIsAllowed() {
        CapturingChain chain = new CapturingChain();
        ServerWebExchange exchange = exchange(HttpMethod.GET, "/api/v1/users/me", "USER");

        filter.filter(exchange, chain).block();

        assertThat(chain.wasInvoked()).isTrue();
    }

    /**
     * The caller's own notifications, their unread count and "mark all read" match no rule, so any authenticated
     * user reaches them, with no role gate; notification-service scopes them to the X-User-Id the gateway injects.
     */
    @Test
    void ownNotificationEndpointsAreOpenToAuthenticatedUser() {
        RouteAuthorizationRules rules = new RouteAuthorizationRules();
        for (var call : List.of(
                Map.entry(HttpMethod.GET, "/api/v1/notifications/me"),
                Map.entry(HttpMethod.GET, "/api/v1/notifications/me/unread-count"),
                Map.entry(HttpMethod.PATCH, "/api/v1/notifications/me/read-all"))) {
            CapturingChain chain = new CapturingChain();
            ServerWebExchange exchange = exchange(call.getKey(), call.getValue(), "USER");

            filter.filter(exchange, chain).block();

            assertThat(chain.wasInvoked()).as(call.toString()).isTrue();
            assertThat(rules.requiredRoles(call.getKey(), PathContainer.parsePath(call.getValue())))
                    .as(call.toString()).isEmpty();
        }
    }

    private static ServerWebExchange exchange(HttpMethod method, String path, String roles) {
        MockServerHttpRequest request = MockServerHttpRequest
                .method(method, path)
                .header(GatewayHeaders.USER_ID, "user-123")
                .header(GatewayHeaders.USER_ROLES, roles)
                .build();
        return MockServerWebExchange.from(request);
    }

    /** Captures whether the request was forwarded downstream. */
    private static final class CapturingChain implements GatewayFilterChain {

        private ServerWebExchange captured;

        @Override
        public Mono<Void> filter(ServerWebExchange exchange) {
            this.captured = exchange;
            return Mono.empty();
        }

        boolean wasInvoked() {
            return captured != null;
        }
    }
}
