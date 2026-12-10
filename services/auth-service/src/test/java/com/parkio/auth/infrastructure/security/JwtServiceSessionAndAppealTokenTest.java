package com.parkio.auth.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import io.jsonwebtoken.JwtException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The {@code sid} claim of an ordinary access token, and the appeal session's token (C1). */
class JwtServiceSessionAndAppealTokenTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final JwtService jwtService = jwtService();

    @Test
    void aTokenOfASessionNamesItAndATokenWithoutOneNamesNone() throws Exception {
        AuthUser user = user(AuthUserStatus.ACTIVE);
        UUID session = UUID.randomUUID();

        String withSession = jwtService.issue(user, session).token();
        String withoutSession = jwtService.issue(user, null).token();

        assertThat(payload(withSession).path("sid").asText()).isEqualTo(session.toString());
        assertThat(payload(withoutSession).has("sid")).isFalse();
        // Both are ordinary access tokens for this service's own endpoints.
        assertThat(jwtService.parse(withSession).userId()).isEqualTo(user.id());
        assertThat(jwtService.parse(withoutSession).userId()).isEqualTo(user.id());
    }

    @Test
    void anAppealTokenIsRestrictedAndRefusedByThisServicesOwnEndpoints() throws Exception {
        AuthUser user = user(AuthUserStatus.SUSPENDED);
        user.bumpSessionEpoch();
        jwtService.configureAppealSession(Duration.ofMinutes(5));

        String token = jwtService.issueAppeal(user).token();

        JsonNode claims = payload(token);
        assertThat(claims.path("sub").asText()).isEqualTo(user.id().toString());
        assertThat(claims.path("aud").toString()).contains("parkio-appeal").doesNotContain("parkio-test-api");
        assertThat(claims.path("scope").asText()).isEqualTo("appeal");
        assertThat(claims.path("roles").isArray()).isTrue();
        assertThat(claims.path("roles")).isEmpty();
        assertThat(claims.path("status").asText()).isEqualTo("SUSPENDED");
        assertThat(claims.path("session_epoch").asLong()).isEqualTo(1L);
        assertThat(claims.has("email")).isFalse();
        assertThat(claims.has("sid")).isFalse();
        assertThat(claims.path("exp").asLong() - claims.path("iat").asLong()).isEqualTo(300L);
        assertThatThrownBy(() -> jwtService.parse(token)).isInstanceOf(JwtException.class);
    }

    @Test
    void anAppealSessionNeedsAPositiveLifetime() {
        assertThatThrownBy(() -> jwtService.configureAppealSession(Duration.ZERO))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> jwtService.configureAppealSession(Duration.ofMinutes(-1)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private JsonNode payload(String jwt) throws Exception {
        return objectMapper.readTree(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]));
    }

    private static AuthUser user(AuthUserStatus status) {
        return new AuthUser(UUID.randomUUID(), "rider@parkio.test", "unused-hash", status, NOW.minusSeconds(60),
                Set.of(new Role(UUID.randomUUID(), RoleName.USER)), NOW.minusSeconds(3600), null);
    }

    private static JwtService jwtService() {
        JwtProperties properties = new JwtProperties();
        properties.setGenerateEphemeralKey(true);
        properties.setIssuer("parkio-test");
        properties.setAudience("parkio-test-api");
        properties.setAccessTokenTtl(Duration.ofMinutes(15));
        return new JwtService(properties, new RsaKeyProvider(properties), Clock.fixed(NOW, ZoneOffset.UTC),
                new ObjectMapper());
    }
}
