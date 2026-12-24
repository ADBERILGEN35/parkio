package com.parkio.gateway.presentation.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistAdminCounts;
import com.parkio.gateway.application.waitlist.WaitlistAdminPage;
import com.parkio.gateway.application.waitlist.WaitlistEmailSender;
import com.parkio.gateway.application.waitlist.WaitlistInterestRepository;
import com.parkio.gateway.application.waitlist.WaitlistRateLimiter;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochUnavailableException;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.client.UserStatusUnavailableException;
import com.parkio.gateway.infrastructure.security.AuthenticatedUser;
import com.parkio.gateway.infrastructure.security.JwtTokenValidator;
import com.parkio.gateway.infrastructure.security.WaitlistAdminSecurityWebFilter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.server.RequestPath;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.reactive.server.EntityExchangeResult;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.reactive.result.method.RequestMappingInfo;
import org.springframework.web.reactive.result.method.annotation.RequestMappingHandlerMapping;
import reactor.core.publisher.Mono;

/**
 * Audit F-01 / F-13 regression: the waitlist admin surface through the real WebFilter
 * chain, handler mapping and controller (full context), with the repository and the
 * identity/status/epoch lookups mocked. Every rejected request is checked for zero admin
 * repository calls, not only its status.
 */
@SpringBootTest
@AutoConfigureWebTestClient
@ActiveProfiles("test")
class WaitlistAdminAccessControlIntegrationTest {

    private static final List<String> ADMIN_PATHS = List.of(
            "/api/v1/waitlist/admin",
            "/api/v1/waitlist/admin/summary",
            "/api/v1/waitlist/export");
    private static final String ALLOWED_ORIGIN = "http://localhost:3000";
    // CORS needs an absolute request URI: with a relative one the same-origin check
    // cannot parse the request's own origin and rejects every Origin as malformed.
    private static final String GATEWAY_BASE = "http://gateway.parkio.test";

    @Autowired
    private WebTestClient webTestClient;

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping handlerMapping;

    @MockitoBean
    private WaitlistInterestRepository repository;

    @MockitoBean
    private JwtTokenValidator tokenValidator;

    @MockitoBean
    private SessionEpochClient sessionEpochClient;

    @MockitoBean
    private UserStatusClient userStatusClient;

    @MockitoBean
    private WaitlistRateLimiter rateLimiter;

    @MockitoBean
    private WaitlistEmailSender emailSender;

    @BeforeEach
    void setUp() {
        when(repository.countConfirmedForExport(any(), any())).thenReturn(0L);
        when(repository.exportConfirmedPage(any(), any(), any(), anyInt())).thenReturn(List.of());
        when(repository.countByStatus()).thenReturn(new WaitlistAdminCounts(0, 0, 0, 0));
        when(repository.findAdminPage(any(), any(), any(), anyInt(), anyInt()))
                .thenReturn(new WaitlistAdminPage(List.of(), 0, 20, 0, 0));
        when(tokenValidator.validate("expired-token"))
                .thenReturn(Mono.error(new IllegalArgumentException("expired")));
        when(tokenValidator.validate("empty-token")).thenReturn(Mono.empty());
        when(sessionEpochClient.fetchCurrentEpoch(anyString())).thenReturn(Mono.just(0L));
        when(userStatusClient.fetchStatus(anyString())).thenReturn(Mono.just(UserStatusLookup.found("ACTIVE")));
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        when(rateLimiter.checkTokenAttempt(anyString())).thenReturn(Mono.empty());
    }

    @Test
    void anonymousRequestsOnEveryMethodAndPathAreDeniedWithoutRepositoryCalls() {
        List<String> paths = List.of(
                "/api/v1/waitlist/admin", "/api/v1/waitlist/admin/",
                "/api/v1/waitlist/admin/summary", "/api/v1/waitlist/admin/summary/",
                "/api/v1/waitlist/admin/search", "/api/v1/waitlist/admin/" + UUID.randomUUID() + "/withdraw",
                "/api/v1/waitlist/export", "/api/v1/waitlist/export/");
        List<HttpMethod> methods = List.of(HttpMethod.GET, HttpMethod.HEAD, HttpMethod.POST, HttpMethod.PUT,
                HttpMethod.PATCH, HttpMethod.DELETE, HttpMethod.OPTIONS);
        for (String path : paths) {
            for (HttpMethod method : methods) {
                exchange(method, path, null).expectStatus().isUnauthorized();
            }
        }
        assertNoAdminRepositoryCalls();
        verify(tokenValidator, never()).validate(anyString());
    }

    @Test
    void anonymousHeadExportNoLongerReturnsCsv() {
        EntityExchangeResult<byte[]> result = webTestClient.method(HttpMethod.HEAD).uri("/api/v1/waitlist/export")
                .exchange()
                .expectStatus().isUnauthorized()
                .expectBody().returnResult();
        assertThat(result.getResponseHeaders().getFirst(HttpHeaders.CONTENT_DISPOSITION)).isNull();
        assertThat(result.getResponseHeaders().getContentType()).isNotEqualTo(MediaType.parseMediaType("text/csv"));
        assertNoAdminRepositoryCalls();
    }

    @Test
    void invalidExpiredOrEmptyTokenIsDenied() {
        for (String path : ADMIN_PATHS) {
            for (HttpMethod method : List.of(HttpMethod.GET, HttpMethod.HEAD)) {
                exchange(method, path, "expired-token").expectStatus().isUnauthorized();
                exchange(method, path, "empty-token").expectStatus().isUnauthorized();
            }
            webTestClient.get().uri(path).header(HttpHeaders.AUTHORIZATION, "Basic YWRtaW46YWRtaW4=")
                    .exchange().expectStatus().isUnauthorized();
        }
        assertNoAdminRepositoryCalls();
    }

    @Test
    void authenticatedNonAdminIsDeniedBeforeEpochOrStatusLookup() {
        for (String role : List.of("USER", "MODERATOR")) {
            String token = token(role, 0L);
            for (String path : ADMIN_PATHS) {
                for (HttpMethod method : List.of(HttpMethod.GET, HttpMethod.HEAD, HttpMethod.POST)) {
                    exchange(method, path, token).expectStatus().isForbidden();
                }
            }
        }
        assertNoAdminRepositoryCalls();
        verify(sessionEpochClient, never()).fetchCurrentEpoch(anyString());
        verify(userStatusClient, never()).fetchStatus(anyString());
    }

    @Test
    void spoofedIdentityHeadersDoNotGrantAccess() {
        webTestClient.get().uri("/api/v1/waitlist/export")
                .header("X-User-Id", UUID.randomUUID().toString())
                .header("X-User-Roles", "ADMIN,SUPER_ADMIN")
                .exchange()
                .expectStatus().isUnauthorized();
        assertNoAdminRepositoryCalls();
    }

    @Test
    void adminAndSuperAdminKeepAccess() {
        for (String role : List.of("ADMIN", "SUPER_ADMIN")) {
            String token = token(role, 0L);
            webTestClient.get().uri("/api/v1/waitlist/admin/summary")
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .exchange()
                    .expectStatus().isOk()
                    .expectBody().jsonPath("$.total").isEqualTo(0);
            webTestClient.get().uri("/api/v1/waitlist/admin?status=CONFIRMED")
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .exchange()
                    .expectStatus().isOk()
                    .expectBody().jsonPath("$.totalElements").isEqualTo(0);
            webTestClient.get().uri("/api/v1/waitlist/export")
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .exchange()
                    .expectStatus().isOk()
                    .expectHeader().contentTypeCompatibleWith("text/csv")
                    .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, "no-store")
                    // The CSV header commits the 200 before the pages are read: wait for the last page.
                    .expectBody().returnResult();
            // HEAD stays available to an authorized admin (WebFlux serves it from @GetMapping).
            webTestClient.method(HttpMethod.HEAD).uri("/api/v1/waitlist/export")
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .exchange()
                    .expectStatus().isOk();
        }
    }

    @Test
    void unsupportedMethodFromAdminIsRefusedByControllerWithoutRepositoryCalls() {
        String token = token("ADMIN", 0L);
        for (String path : ADMIN_PATHS) {
            for (HttpMethod method : List.of(HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE)) {
                exchange(method, path, token).expectStatus().isEqualTo(HttpStatus.METHOD_NOT_ALLOWED);
            }
        }
        assertNoAdminRepositoryCalls();
    }

    @Test
    void suspendedBannedDeletedOrUnknownAccountsAreDenied() {
        for (String status : List.of("SUSPENDED", "BANNED", "DELETED", "PENDING_DELETION")) {
            String userId = UUID.randomUUID().toString();
            String token = token(userId, "ADMIN", 0L);
            when(userStatusClient.fetchStatus(userId)).thenReturn(Mono.just(UserStatusLookup.found(status)));
            for (String path : ADMIN_PATHS) {
                exchange(HttpMethod.GET, path, token).expectStatus().isForbidden()
                        .expectBody().jsonPath("$.code").isEqualTo("ACCOUNT_NOT_ACTIVE");
                exchange(HttpMethod.HEAD, path, token).expectStatus().isForbidden();
            }
        }
        String unknownId = UUID.randomUUID().toString();
        when(userStatusClient.fetchStatus(unknownId)).thenReturn(Mono.just(UserStatusLookup.notFound()));
        // No profile yet: denied all the same, as an account still being set up.
        exchange(HttpMethod.GET, "/api/v1/waitlist/export", token(unknownId, "ADMIN", 0L))
                .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
                .expectBody().jsonPath("$.code").isEqualTo("ACCOUNT_SETUP_PENDING");
        assertNoAdminRepositoryCalls();
    }

    /** PG-20: the lookup by address and the removal are POSTs, and stand behind every check of the reads. */
    @Test
    void lookupAndRemovalAreDeniedLikeTheReads() {
        String suspended = UUID.randomUUID().toString();
        when(userStatusClient.fetchStatus(suspended)).thenReturn(Mono.just(UserStatusLookup.found("SUSPENDED")));
        String signedOut = UUID.randomUUID().toString();
        when(sessionEpochClient.fetchCurrentEpoch(signedOut)).thenReturn(Mono.just(4L));
        String statusDown = UUID.randomUUID().toString();
        when(userStatusClient.fetchStatus(statusDown))
                .thenReturn(Mono.error(new UserStatusUnavailableException("down")));
        for (String path : List.of("/api/v1/waitlist/admin/search",
                "/api/v1/waitlist/admin/" + UUID.randomUUID() + "/withdraw")) {
            post(path, null, HttpStatus.UNAUTHORIZED, "MISSING_TOKEN");
            post(path, "expired-token", HttpStatus.UNAUTHORIZED, "INVALID_TOKEN");
            post(path, token("USER", 0L), HttpStatus.FORBIDDEN, "FORBIDDEN");
            post(path, token("MODERATOR", 0L), HttpStatus.FORBIDDEN, "FORBIDDEN");
            post(path, token(suspended, "ADMIN", 0L), HttpStatus.FORBIDDEN, "ACCOUNT_NOT_ACTIVE");
            post(path, token(signedOut, "SUPER_ADMIN", 3L), HttpStatus.UNAUTHORIZED, "TOKEN_REVOKED");
            post(path, token(statusDown, "ADMIN", 0L), HttpStatus.SERVICE_UNAVAILABLE, "USER_STATUS_UNAVAILABLE");
        }
        assertNoAdminRepositoryCalls();
    }

    private void post(String path, String token, HttpStatus status, String code) {
        WebTestClient.RequestBodySpec spec = webTestClient.post().uri(path);
        if (token != null) {
            spec.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        }
        spec.contentType(MediaType.APPLICATION_JSON).bodyValue("{\"email\":\"someone@parkio.test\"}")
                .exchange()
                .expectStatus().isEqualTo(status)
                .expectBody().jsonPath("$.code").isEqualTo(code);
    }

    @Test
    void staleSessionEpochIsDeniedAndLegacyTokenFailsAfterBump() {
        String userId = UUID.randomUUID().toString();
        when(sessionEpochClient.fetchCurrentEpoch(userId)).thenReturn(Mono.just(4L));
        for (String path : ADMIN_PATHS) {
            exchange(HttpMethod.GET, path, token(userId, "SUPER_ADMIN", 3L)).expectStatus().isUnauthorized()
                    .expectBody().jsonPath("$.code").isEqualTo("TOKEN_REVOKED");
            exchange(HttpMethod.HEAD, path, token(userId, "SUPER_ADMIN", 3L)).expectStatus().isUnauthorized();
            exchange(HttpMethod.GET, path, token(userId, "SUPER_ADMIN", null)).expectStatus().isUnauthorized();
        }
        assertNoAdminRepositoryCalls();
        // Revocation is decided before the account-status lookup, as on routed traffic.
        verify(userStatusClient, never()).fetchStatus(userId);

        exchange(HttpMethod.GET, "/api/v1/waitlist/admin/summary", token(userId, "SUPER_ADMIN", 4L))
                .expectStatus().isOk();
    }

    @Test
    void epochOrStatusLookupFailureFailsClosed() {
        String epochDown = UUID.randomUUID().toString();
        when(sessionEpochClient.fetchCurrentEpoch(epochDown))
                .thenReturn(Mono.error(new SessionEpochUnavailableException("down")));
        String statusDown = UUID.randomUUID().toString();
        when(userStatusClient.fetchStatus(statusDown))
                .thenReturn(Mono.error(new UserStatusUnavailableException("down")));
        for (String path : ADMIN_PATHS) {
            exchange(HttpMethod.GET, path, token(epochDown, "ADMIN", 0L))
                    .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
                    .expectBody().jsonPath("$.code").isEqualTo("SESSION_EPOCH_UNAVAILABLE");
            exchange(HttpMethod.GET, path, token(statusDown, "ADMIN", 0L))
                    .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
                    .expectBody().jsonPath("$.code").isEqualTo("USER_STATUS_UNAVAILABLE");
            exchange(HttpMethod.HEAD, path, token(epochDown, "ADMIN", 0L))
                    .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
            exchange(HttpMethod.HEAD, path, token(statusDown, "ADMIN", 0L))
                    .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        }
        assertNoAdminRepositoryCalls();
    }

    @Test
    void corsPreflightIsAnsweredWithoutAuthenticationOrHandlerExecution() {
        for (String path : ADMIN_PATHS) {
            webTestClient.options().uri(GATEWAY_BASE + path)
                    .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                    .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "GET")
                    .header(HttpHeaders.ACCESS_CONTROL_REQUEST_HEADERS, "authorization")
                    .exchange()
                    .expectStatus().isOk()
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true");
            webTestClient.options().uri(GATEWAY_BASE + path)
                    .header(HttpHeaders.ORIGIN, "https://attacker.invalid")
                    .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "GET")
                    .exchange()
                    .expectStatus().isForbidden()
                    .expectHeader().doesNotExist(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN);
        }
        assertNoAdminRepositoryCalls();
        verify(tokenValidator, never()).validate(anyString());
    }

    @Test
    void credentialedCrossOriginAdminRequestStillCarriesCorsHeaders() {
        webTestClient.get().uri(GATEWAY_BASE + "/api/v1/waitlist/admin/summary")
                .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token("ADMIN", 0L))
                .exchange()
                .expectStatus().isOk()
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN);
    }

    /**
     * #687: the 401/403 this filter writes itself must carry CORS headers. Without them, the
     * browser hides a cross-origin 401 as a network error, so after the access token expires the
     * admin client never sees the 401 and never refreshes.
     */
    @Test
    void crossOriginUnauthorizedAndForbiddenAnswersCarryCorsHeadersAndTheTraceId() {
        String userToken = token("USER", 0L);
        String staleUser = UUID.randomUUID().toString();
        when(sessionEpochClient.fetchCurrentEpoch(staleUser)).thenReturn(Mono.just(2L));
        String staleToken = token(staleUser, "ADMIN", 1L);
        for (String path : ADMIN_PATHS) {
            crossOrigin(path, null, "corr-missing-token")
                    .expectStatus().isUnauthorized()
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true")
                    .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-missing-token")
                    .expectBody()
                    .jsonPath("$.code").isEqualTo("MISSING_TOKEN")
                    .jsonPath("$.traceId").isEqualTo("corr-missing-token");
            crossOrigin(path, "expired-token", "corr-expired-token")
                    .expectStatus().isUnauthorized()
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                    .expectBody()
                    .jsonPath("$.code").isEqualTo("INVALID_TOKEN")
                    .jsonPath("$.traceId").isEqualTo("corr-expired-token");
            crossOrigin(path, staleToken, "corr-revoked-token")
                    .expectStatus().isUnauthorized()
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                    .expectBody()
                    .jsonPath("$.code").isEqualTo("TOKEN_REVOKED")
                    .jsonPath("$.traceId").isEqualTo("corr-revoked-token");
            crossOrigin(path, userToken, "corr-forbidden")
                    .expectStatus().isForbidden()
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                    .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true")
                    .expectBody()
                    .jsonPath("$.code").isEqualTo("FORBIDDEN")
                    .jsonPath("$.traceId").isEqualTo("corr-forbidden");
        }
        assertNoAdminRepositoryCalls();
    }

    /**
     * #687: errors the gateway writes itself, outside the routed filter chain, quote the request's
     * correlation id as {@code traceId}, which the clients' error schema requires. Without a
     * client-supplied id the gateway generates one and echoes it.
     */
    @Test
    void errorsTheGatewayWritesItselfCarryTheTraceId() {
        AtomicReference<String> generated = new AtomicReference<>();
        webTestClient.get().uri("/api/v1/waitlist/admin/summary")
                .exchange()
                .expectStatus().isUnauthorized()
                .expectHeader().value(GatewayHeaders.CORRELATION_ID, generated::set)
                .expectBody()
                .jsonPath("$.traceId").value(traceId -> assertThat(traceId).isEqualTo(generated.get()));
        assertThat(generated.get()).isNotBlank();

        // WaitlistExceptionHandler: the export's filter error and a public endpoint's validation error.
        webTestClient.get()
                .uri(uri -> uri.path("/api/v1/waitlist/export")
                        .queryParam("createdFrom", "2000-01-01T00:00:00Z").build())
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token("ADMIN", 0L))
                .header(GatewayHeaders.CORRELATION_ID, "corr-export-filter")
                .exchange()
                .expectStatus().isBadRequest()
                .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-export-filter")
                .expectBody()
                .jsonPath("$.code").isEqualTo("WAITLIST_EXPORT_FILTER_INVALID")
                .jsonPath("$.traceId").isEqualTo("corr-export-filter");
        webTestClient.post().uri("/api/v1/waitlist/confirm")
                .header(GatewayHeaders.CORRELATION_ID, "corr-confirm-invalid")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{}")
                .exchange()
                .expectStatus().isBadRequest()
                .expectBody()
                .jsonPath("$.code").isEqualTo("VALIDATION_ERROR")
                .jsonPath("$.traceId").isEqualTo("corr-confirm-invalid");
        assertNoAdminRepositoryCalls();
    }

    /**
     * #722: an input error that no handler of the gateway answers (a typed query parameter that does
     * not parse) used to reach Spring Boot's default error handler, whose body has no code and no
     * traceId. It is now an ApiError like every other error the gateway writes.
     */
    @Test
    void inputErrorsCarryAnApiErrorCodeAndTheTraceId() {
        String token = token("ADMIN", 0L);
        for (String uri : List.of(
                "/api/v1/waitlist/admin?status=BOGUS",
                "/api/v1/waitlist/admin?createdFrom=yesterday",
                "/api/v1/waitlist/admin?page=first",
                "/api/v1/waitlist/export?confirmedFrom=yesterday")) {
            webTestClient.get().uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .header(GatewayHeaders.CORRELATION_ID, "corr-input-error")
                    .exchange()
                    .expectStatus().isBadRequest()
                    .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-input-error")
                    .expectHeader().contentTypeCompatibleWith(MediaType.APPLICATION_JSON)
                    .expectBody()
                    .jsonPath("$.code").isEqualTo("BAD_REQUEST")
                    .jsonPath("$.message").isEqualTo("Request is malformed or invalid.")
                    .jsonPath("$.traceId").isEqualTo("corr-input-error")
                    .jsonPath("$.timestamp").isNotEmpty();
        }
        assertNoAdminRepositoryCalls();
    }

    /** #722: the gateway's own 405 and 404 are ApiErrors with the traceId too. */
    @Test
    void aWrongMethodAndAnUnknownPathCarryAnApiErrorCodeAndTheTraceId() {
        webTestClient.post().uri("/api/v1/waitlist/admin")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token("ADMIN", 0L))
                .header(GatewayHeaders.CORRELATION_ID, "corr-wrong-method")
                .exchange()
                .expectStatus().isEqualTo(HttpStatus.METHOD_NOT_ALLOWED)
                .expectHeader().value(HttpHeaders.ALLOW, allow -> assertThat(allow).contains("GET"))
                .expectBody()
                .jsonPath("$.code").isEqualTo("METHOD_NOT_ALLOWED")
                .jsonPath("$.traceId").isEqualTo("corr-wrong-method");
        webTestClient.get().uri("/api/v1/no-such-route")
                .header(GatewayHeaders.CORRELATION_ID, "corr-unknown-path")
                .exchange()
                .expectStatus().isNotFound()
                .expectBody()
                .jsonPath("$.code").isEqualTo("NOT_FOUND")
                .jsonPath("$.message").isEqualTo("Resource not found.")
                .jsonPath("$.traceId").isEqualTo("corr-unknown-path");
        assertNoAdminRepositoryCalls();
    }

    /**
     * #726 review: the gateway's own 400 and 405 keep the CORS headers CorsWebFilter set, so a
     * browser lets the client read them, and their correlation id.
     */
    @Test
    void crossOriginInputAndMethodErrorsKeepTheirCorsHeaders() {
        String token = token("ADMIN", 0L);
        webTestClient.get().uri(GATEWAY_BASE + "/api/v1/waitlist/admin?status=BOGUS")
                .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .header(GatewayHeaders.CORRELATION_ID, "corr-cors-input")
                .exchange()
                .expectStatus().isBadRequest()
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true")
                .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-cors-input")
                .expectBody()
                .jsonPath("$.code").isEqualTo("BAD_REQUEST")
                .jsonPath("$.traceId").isEqualTo("corr-cors-input");
        webTestClient.post().uri(GATEWAY_BASE + "/api/v1/waitlist/admin")
                .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .header(GatewayHeaders.CORRELATION_ID, "corr-cors-method")
                .exchange()
                .expectStatus().isEqualTo(HttpStatus.METHOD_NOT_ALLOWED)
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true")
                .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-cors-method")
                .expectBody()
                .jsonPath("$.code").isEqualTo("METHOD_NOT_ALLOWED")
                .jsonPath("$.traceId").isEqualTo("corr-cors-method");
        assertNoAdminRepositoryCalls();
    }

    @Test
    void publicWaitlistFlowsStayAnonymous() {
        webTestClient.post().uri("/api/v1/waitlist/confirm")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"token\":\"unknown-token\"}")
                .exchange()
                .expectStatus().value(status -> assertThat(status).isNotIn(401, 403));
        webTestClient.post().uri("/api/v1/waitlist/withdraw")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"token\":\"unknown-token\"}")
                .exchange()
                .expectStatus().value(status -> assertThat(status).isNotIn(401, 403));
        webTestClient.post().uri("/api/v1/waitlist/resend")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{\"email\":\"someone@parkio.test\"}")
                .exchange()
                .expectStatus().isAccepted();
        verify(repository).confirmByTokenHash(anyString(), any());
        verify(repository).withdrawByTokenHash(anyString(), any());
        verify(tokenValidator, never()).validate(anyString());
    }

    @Test
    void everyNonPublicWaitlistMappingIsProtectedByPath() {
        Set<String> publicPosts = Set.of(
                "/api/v1/waitlist", "/api/v1/waitlist/confirm",
                "/api/v1/waitlist/withdraw", "/api/v1/waitlist/resend");
        int checked = 0;
        for (var entry : handlerMapping.getHandlerMethods().entrySet()) {
            RequestMappingInfo info = entry.getKey();
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (var pattern : info.getPatternsCondition().getPatterns()) {
                String path = pattern.getPatternString();
                // By path, not by controller class: a new controller for the waiting list is checked too.
                if (!path.startsWith("/api/v1/waitlist")) {
                    continue;
                }
                checked++;
                if (publicPosts.contains(path) && methods.equals(Set.of(RequestMethod.POST))) {
                    continue;
                }
                assertThat(isProtected(path))
                        .as("%s %s must be covered by WaitlistAdminSecurityWebFilter", methods, path)
                        .isTrue();
            }
        }
        assertThat(checked).isEqualTo(9);
    }

    private static boolean isProtected(String path) {
        return WaitlistAdminSecurityWebFilter.isProtected(RequestPath.parse(path, null).pathWithinApplication());
    }

    private WebTestClient.ResponseSpec crossOrigin(String path, String token, String correlationId) {
        WebTestClient.RequestHeadersSpec<?> spec = webTestClient.get().uri(GATEWAY_BASE + path)
                .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                .header(GatewayHeaders.CORRELATION_ID, correlationId);
        if (token != null) {
            spec = spec.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        }
        return spec.exchange();
    }

    private WebTestClient.ResponseSpec exchange(HttpMethod method, String path, String token) {
        WebTestClient.RequestBodySpec spec = webTestClient.method(method).uri(path);
        if (token != null) {
            spec.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        }
        return spec.exchange();
    }

    private String token(String role, Long sessionEpoch) {
        return token(UUID.randomUUID().toString(), role, sessionEpoch);
    }

    private String token(String userId, String role, Long sessionEpoch) {
        String token = "tok-" + UUID.randomUUID();
        when(tokenValidator.validate(token)).thenReturn(Mono.just(new AuthenticatedUser(
                userId, role.toLowerCase() + "@parkio.test", List.of(role), "ACTIVE", sessionEpoch)));
        return token;
    }

    private void assertNoAdminRepositoryCalls() {
        verify(repository, never()).countConfirmedForExport(any(), any());
        verify(repository, never()).exportConfirmedPage(any(), any(), any(), anyInt());
        verify(repository, never()).countByStatus();
        verify(repository, never()).findAdminPage(any(), any(), any(), anyInt(), anyInt());
        verify(repository, never()).findByEmailHash(anyString());
        verify(repository, never()).withdrawById(any(), any());
        clearInvocations(repository);
    }
}
