package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.security.JwtService;
import com.parkio.auth.infrastructure.security.RsaKeyProvider;
import com.parkio.gateway.infrastructure.config.GatewayPublicSurfaceProperties;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/** Tokens auth-service signs, as the gateway reads them: the session they belong to, and the appeal session. */
class AuthSessionTokenContractTest {

    private JwtService issuer;
    private JwtTokenValidator validator;
    private AuthenticationGlobalFilter authentication;

    @BeforeEach
    void setUp() {
        com.parkio.auth.infrastructure.security.JwtProperties authJwt =
                new com.parkio.auth.infrastructure.security.JwtProperties();
        authJwt.setIssuer("parkio-test");
        authJwt.setAudience("parkio-test-api");
        authJwt.setAccessTokenTtl(Duration.ofMinutes(15));
        authJwt.setGenerateEphemeralKey(true);
        RsaKeyProvider keys = new RsaKeyProvider(authJwt);
        issuer = new JwtService(authJwt, keys, Clock.systemUTC(), new ObjectMapper());

        JwtProperties gatewayJwt = new JwtProperties();
        gatewayJwt.setIssuer("parkio-test");
        gatewayJwt.setAudience("parkio-test-api");
        gatewayJwt.setAppealAudience("parkio-appeal");
        validator = new JwtTokenValidator(gatewayJwt, keyId -> Mono.just(keys.publicKey()), new ObjectMapper());
        authentication = new AuthenticationGlobalFilter(new PublicEndpoints(new GatewayPublicSurfaceProperties()),
                validator, new GatewayErrorResponseWriter(new ObjectMapper(), Clock.systemUTC()));
    }

    @Test
    void theSessionAuthNamesReachesTheServicesAndAClientCopyDoesNot() {
        UUID session = UUID.randomUUID();
        String token = issuer.issue(account(AuthUserStatus.ACTIVE), session).token();

        ServerWebExchange forwarded = forward(token, "forged-session");

        assertThat(forwarded.getRequest().getHeaders().get(GatewayHeaders.SESSION_ID))
                .containsExactly(session.toString());
    }

    @Test
    void aTokenAuthIssuedWithoutASessionForwardsNone() {
        String token = issuer.issue(account(AuthUserStatus.ACTIVE), null).token();

        ServerWebExchange forwarded = forward(token, "forged-session");

        assertThat(forwarded.getRequest().getHeaders().get(GatewayHeaders.SESSION_ID)).isNull();
    }

    @Test
    void anAppealTokenAuthIssuesIsAnAppealSessionWithoutRolesOrASession() {
        AuthUser suspended = account(AuthUserStatus.SUSPENDED);

        AuthenticatedUser user = validator.validate(issuer.issueAppeal(suspended).token()).block();

        assertThat(user).isNotNull();
        assertThat(user.appealSession()).isTrue();
        assertThat(user.userId()).isEqualTo(suspended.id().toString());
        assertThat(user.roles()).isEmpty();
        assertThat(user.status()).isEqualTo("SUSPENDED");
        assertThat(user.sessionId()).isNull();
    }

    private ServerWebExchange forward(String token, String clientSession) {
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest
                .get("/api/v1/users/me")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .header(GatewayHeaders.SESSION_ID, clientSession)
                .build());
        Capture chain = new Capture();
        authentication.filter(exchange, chain).block();
        assertThat(chain.exchange).as("forwarded").isNotNull();
        return chain.exchange;
    }

    private static AuthUser account(AuthUserStatus status) {
        Instant now = Instant.now();
        return new AuthUser(UUID.randomUUID(), "synthetic@parkio.example", "synthetic-hash", status, now,
                Set.of(new Role(UUID.randomUUID(), RoleName.USER)), now.minusSeconds(3600), null);
    }

    private static final class Capture implements GatewayFilterChain {

        private ServerWebExchange exchange;

        @Override
        public Mono<Void> filter(ServerWebExchange exchange) {
            this.exchange = exchange;
            return Mono.empty();
        }
    }
}
