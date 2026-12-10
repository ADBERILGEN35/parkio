package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochProperties;
import com.parkio.gateway.infrastructure.client.UserStatusCache;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.client.UserStatusProperties;
import com.parkio.gateway.infrastructure.client.UserStatusUnavailableException;
import com.parkio.gateway.infrastructure.config.ClientIpResolver;
import com.parkio.gateway.infrastructure.config.GatewayPublicSurfaceProperties;
import com.parkio.gateway.infrastructure.config.RateLimitConfig;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import com.parkio.gateway.shared.GatewayHeaders;
import io.jsonwebtoken.Jwts;
import java.io.IOException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * The appeal session of a suspended account through the routed edge chain (authentication,
 * authorization, session epoch, account status): it reaches the two appeal routes and nothing
 * else, only while the account is suspended and the session epoch is current, and never with
 * roles. Ordinary access tokens are handled exactly as before.
 */
class AppealSessionEdgeTest {

    private static final String KEY_ID = "appeal-test-key";
    private static final String ISSUER = "parkio-auth";
    private static final String API_AUDIENCE = "parkio-api";
    private static final String APPEAL_AUDIENCE = "parkio-appeal";
    private static final String USER_ID = "33333333-3333-3333-3333-333333333333";
    private static final long EPOCH = 4L;
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-10T00:00:00Z"), ZoneOffset.UTC);
    private static KeyPair keyPair;

    private final SessionEpochClient epochClient = mock(SessionEpochClient.class);
    private final UserStatusClient statusClient = mock(UserStatusClient.class);

    @BeforeAll
    static void generateKey() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        keyPair = generator.generateKeyPair();
    }

    @ParameterizedTest
    @ValueSource(strings = {"GET /api/v1/moderation/cases/me", "POST /api/v1/moderation/appeals"})
    void appealSessionOfASuspendedAccountReachesTheAppealRoutesWithoutRoles(String route) {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange(route, appealToken(EPOCH, List.of("USER", "ADMIN")));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isTrue();
        HttpHeaders forwarded = capture.exchange.getRequest().getHeaders();
        assertThat(forwarded.getFirst(GatewayHeaders.USER_ID)).isEqualTo(USER_ID);
        assertThat(forwarded.getFirst(GatewayHeaders.USER_ROLES)).isEmpty();
        assertThat(forwarded.getFirst(GatewayHeaders.USER_EMAIL)).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "GET /api/v1/users/me",
            "GET /api/v1/notifications/me",
            "GET /api/v1/moderation/reports/me",
            "POST /api/v1/moderation/reports",
            "GET /api/v1/moderation/cases",
            "GET /api/v1/moderation/cases/me/extra",
            "POST /api/v1/moderation/cases/me",
            "GET /api/v1/moderation/appeals",
            "POST /api/v1/moderation/appeals/00000000-0000-0000-0000-000000000001/resolve",
            "GET /api/v1/admin/users",
            "GET /api/v1/analytics/platform",
            "GET /api/v1/parking/review-queue",
            "DELETE /api/v1/account"})
    void appealSessionIsRefusedOnEveryOtherRouteEvenForAStaffAccount(String route) {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange =
                exchange(route, appealToken(EPOCH, List.of("USER", "MODERATOR", "ADMIN", "SUPER_ADMIN")));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(errorCode(exchange)).isEqualTo("FORBIDDEN");
        verify(statusClient, never()).fetchStatus(anyString());
    }

    /**
     * Spellings of the two appeal routes that are not the routes themselves never reach a
     * service with an appeal token: path canonicalization refuses some first, the appeal route
     * check refuses the rest.
     */
    @ParameterizedTest
    @ValueSource(strings = {
            "GET /api/v1/moderation/cases/me/",
            "POST /api/v1/moderation/appeals/",
            "GET /api/v1/moderation/cases;v=1/me",
            "GET /api/v1/moderation/cases/me;v=1",
            "GET /api/v1/moderation/cases%2Fme",
            "GET /api/v1/moderation%2Fcases/me",
            "GET /API/V1/MODERATION/CASES/ME",
            "GET /api/v1/moderation/Cases/Me",
            "HEAD /api/v1/moderation/cases/me",
            "OPTIONS /api/v1/moderation/cases/me",
            "OPTIONS /api/v1/moderation/appeals",
            "HEAD /api/v1/moderation/appeals"})
    void otherSpellingsOfTheAppealRoutesAreRefused(String route) {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        String[] parts = route.split(" ", 2);
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest
                .method(HttpMethod.valueOf(parts[0]), java.net.URI.create("http://gateway.test" + parts[1]))
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + appealToken(EPOCH, List.of("ADMIN")))
                .build());

        PublicEndpoints publicEndpoints = new PublicEndpoints(new GatewayPublicSurfaceProperties());
        List<GlobalFilter> filters = List.of(
                new com.parkio.gateway.infrastructure.web.PathCanonicalizationGlobalFilter(errorWriter()),
                new AuthenticationGlobalFilter(publicEndpoints, validator(APPEAL_AUDIENCE), errorWriter()),
                new AuthorizationGlobalFilter(new RouteAuthorizationRules(), errorWriter()),
                new SessionEpochGlobalFilter(publicEndpoints, epochVerifier()),
                new AccountStatusGlobalFilter(publicEndpoints, statusVerifier()));
        chain(filters, 0, capture).filter(exchange).block();

        assertThat(capture.forwarded()).as(route).isFalse();
        assertThat(exchange.getResponse().getStatusCode().is4xxClientError()).as(route).isTrue();
        verify(statusClient, never()).fetchStatus(anyString());
    }

    @ParameterizedTest
    @ValueSource(strings = {"ACTIVE", "BANNED", "PENDING_DELETION"})
    void appealSessionOfAnAccountThatIsNoLongerSuspendedIsRevoked(String status) {
        account(status, EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", appealToken(EPOCH, List.of()));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("TOKEN_REVOKED");
    }

    @Test
    void appealSessionOfAnAccountWithoutAProfileIsRevoked() {
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(Mono.just(EPOCH));
        when(statusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.notFound()));
        MockServerWebExchange exchange = exchange("POST /api/v1/moderation/appeals", appealToken(EPOCH, List.of()));

        run(APPEAL_AUDIENCE, exchange, new Capture());

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("TOKEN_REVOKED");
    }

    @Test
    void appealSessionFailsClosedWhenTheStatusCannotBeRead() {
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(Mono.just(EPOCH));
        when(statusClient.fetchStatus(USER_ID))
                .thenReturn(Mono.error(new UserStatusUnavailableException("user-service down")));
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", appealToken(EPOCH, List.of()));

        run(APPEAL_AUDIENCE, exchange, new Capture());

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(errorCode(exchange)).isEqualTo("USER_STATUS_UNAVAILABLE");
    }

    @Test
    void appealSessionFromAnEarlierSessionEpochIsRevoked() {
        account("SUSPENDED", EPOCH + 1);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", appealToken(EPOCH, List.of()));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("TOKEN_REVOKED");
    }

    @Test
    void appealAudienceIsRefusedLikeAnyWrongAudienceWhenTheFeatureIsOff() {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", appealToken(EPOCH, List.of()));

        run("", exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("INVALID_TOKEN");
    }

    @Test
    void appealAudienceWithoutTheAppealScopeIsRefused() {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        String token = token(Set.of(APPEAL_AUDIENCE), null, EPOCH, List.of());
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", token);

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("INVALID_TOKEN");
    }

    /** A token naming both audiences gains nothing: it is an appeal session. */
    @Test
    void tokenNamingTheAppealAudienceStaysAnAppealSessionAlsoWithTheApiAudience() {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        String token = token(Set.of(API_AUDIENCE, APPEAL_AUDIENCE), "appeal", EPOCH, List.of("ADMIN"));
        MockServerWebExchange exchange = exchange("GET /api/v1/admin/users", token);

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void ordinaryTokenOfASuspendedAccountIsRefusedAsBefore() {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("GET /api/v1/moderation/cases/me", apiToken(EPOCH, List.of("USER")));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(errorCode(exchange)).isEqualTo("ACCOUNT_NOT_ACTIVE");
    }

    @Test
    void ordinaryTokenFromAnEarlierSessionEpochIsRevokedAsBefore() {
        account("SUSPENDED", EPOCH + 1);
        MockServerWebExchange exchange = exchange("GET /api/v1/users/me", apiToken(EPOCH, List.of("USER")));

        run(APPEAL_AUDIENCE, exchange, new Capture());

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(errorCode(exchange)).isEqualTo("TOKEN_REVOKED");
    }

    @Test
    void ordinaryTokenOfAnActiveAccountIsForwardedWithItsRolesAsBefore() {
        account("ACTIVE", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("GET /api/v1/admin/users", apiToken(EPOCH, List.of("USER", "ADMIN")));

        run(APPEAL_AUDIENCE, exchange, capture);

        assertThat(capture.forwarded()).isTrue();
        HttpHeaders forwarded = capture.exchange.getRequest().getHeaders();
        assertThat(forwarded.getFirst(GatewayHeaders.USER_ROLES)).isEqualTo("USER,ADMIN");
        assertThat(forwarded.getFirst(GatewayHeaders.USER_EMAIL)).isEqualTo("rider@parkio.test");
        assertThat(capture.exchange.getAttributes()).doesNotContainKey(GatewayHeaders.APPEAL_SESSION_ATTRIBUTE);
    }

    @Test
    void appealSessionRequestsAreRateLimitedPerAccount() {
        account("SUSPENDED", EPOCH);
        Capture capture = new Capture();
        MockServerWebExchange exchange = exchange("POST /api/v1/moderation/appeals", appealToken(EPOCH, List.of()));

        run(APPEAL_AUDIENCE, exchange, capture);

        String key = new RateLimitConfig().userOrIpKeyResolver(new ClientIpResolver(List.of()))
                .resolve(capture.exchange).block();
        assertThat(key).isEqualTo("user:" + USER_ID);
    }

    @Test
    void appealSessionCannotReachTheWaitlistAdministration() {
        account("SUSPENDED", EPOCH);
        MockServerWebExchange exchange =
                exchange("GET /api/v1/waitlist/admin/summary", appealToken(EPOCH, List.of("ADMIN")));
        WaitlistAdminSecurityWebFilter filter = new WaitlistAdminSecurityWebFilter(
                validator(APPEAL_AUDIENCE), epochVerifier(), statusVerifier(), errorWriter());
        boolean[] reached = {false};

        filter.filter(exchange, ex -> {
            reached[0] = true;
            return Mono.empty();
        }).block();

        assertThat(reached[0]).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(errorCode(exchange)).isEqualTo("FORBIDDEN");
    }

    private void account(String status, long currentEpoch) {
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(Mono.just(currentEpoch));
        when(statusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.found(status)));
    }

    private void run(String appealAudience, ServerWebExchange exchange, Capture capture) {
        PublicEndpoints publicEndpoints = new PublicEndpoints(new GatewayPublicSurfaceProperties());
        List<GlobalFilter> filters = List.of(
                new AuthenticationGlobalFilter(publicEndpoints, validator(appealAudience), errorWriter()),
                new AuthorizationGlobalFilter(new RouteAuthorizationRules(), errorWriter()),
                new SessionEpochGlobalFilter(publicEndpoints, epochVerifier()),
                new AccountStatusGlobalFilter(publicEndpoints, statusVerifier()));
        chain(filters, 0, capture).filter(exchange).block();
    }

    private static GatewayFilterChain chain(List<GlobalFilter> filters, int index, Capture capture) {
        return exchange -> index == filters.size()
                ? capture.filter(exchange)
                : filters.get(index).filter(exchange, chain(filters, index + 1, capture));
    }

    private SessionEpochVerifier epochVerifier() {
        return new SessionEpochVerifier(epochClient, new SessionEpochCache(CLOCK, new SessionEpochProperties()),
                errorWriter());
    }

    private AccountStatusVerifier statusVerifier() {
        return new AccountStatusVerifier(statusClient, new UserStatusCache(CLOCK, new UserStatusProperties()),
                errorWriter());
    }

    private static JwtTokenValidator validator(String appealAudience) {
        JwtProperties properties = new JwtProperties();
        properties.setIssuer(ISSUER);
        properties.setAudience(API_AUDIENCE);
        properties.setAppealAudience(appealAudience);
        properties.setJwksUri("http://unused.test/jwks");
        RSAPublicKey publicKey = (RSAPublicKey) keyPair.getPublic();
        return new JwtTokenValidator(properties, keyId -> Mono.just(publicKey), new ObjectMapper());
    }

    private static GatewayErrorResponseWriter errorWriter() {
        return new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(), CLOCK);
    }

    private static MockServerWebExchange exchange(String route, String token) {
        String[] parts = route.split(" ", 2);
        return MockServerWebExchange.from(MockServerHttpRequest.method(HttpMethod.valueOf(parts[0]), parts[1])
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                // A client cannot add roles or an identity of its own.
                .header(GatewayHeaders.USER_ROLES, "ADMIN")
                .header(GatewayHeaders.USER_ID, "44444444-4444-4444-4444-444444444444")
                .build());
    }

    private static String appealToken(long epoch, List<String> roles) {
        return token(Set.of(APPEAL_AUDIENCE), "appeal", epoch, roles);
    }

    private static String apiToken(long epoch, List<String> roles) {
        return token(Set.of(API_AUDIENCE), null, epoch, roles);
    }

    private static String token(Set<String> audiences, String scope, long epoch, List<String> roles) {
        Instant now = Instant.now();
        var builder = Jwts.builder()
                .header().keyId(KEY_ID).and()
                .issuer(ISSUER)
                .audience().add(audiences).and()
                .subject(USER_ID)
                .claim("email", "rider@parkio.test")
                .claim("roles", roles)
                .claim("status", "SUSPENDED")
                .claim("session_epoch", epoch)
                .issuedAt(Date.from(now))
                .expiration(Date.from(now.plus(15, ChronoUnit.MINUTES)));
        if (scope != null) {
            builder.claim("scope", scope);
        }
        return builder.signWith((RSAPrivateKey) keyPair.getPrivate(), Jwts.SIG.RS256).compact();
    }

    private static String errorCode(MockServerWebExchange exchange) {
        try {
            return new ObjectMapper().readTree(exchange.getResponse().getBodyAsString().block()).path("code").asText();
        } catch (IOException ex) {
            throw new AssertionError("Response body is not JSON", ex);
        }
    }

    private static final class Capture implements GatewayFilterChain {

        private ServerWebExchange exchange;

        @Override
        public Mono<Void> filter(ServerWebExchange exchange) {
            this.exchange = exchange;
            return Mono.empty();
        }

        boolean forwarded() {
            return exchange != null;
        }
    }
}
