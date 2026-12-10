package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * The appeal session of a suspended account ({@code POST /api/v1/auth/appeal-session}) and what a refresh tells
 * a suspended account, through the real filter chain. The web and mobile apps read exactly these shapes.
 */
@SpringBootTest
@AutoConfigureMockMvc
class AppealSessionHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String MOBILE_HEADER = "X-Parkio-Client";
    private static final String ALLOWED_ORIGIN = "http://localhost:5173";
    private static final String PASSWORD = "Testtest-testtest-1A";
    private static final String APPEAL_SESSION = "/api/v1/auth/appeal-session";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private AuthUserRepository authUsers;

    @Autowired
    private RoleRepository roleRepository;

    @Autowired
    private PasswordHasher passwordHasher;

    @Autowired
    private RefreshTokenRepository refreshTokens;

    @Autowired
    private RefreshTokenHasher refreshTokenHasher;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private LoginFailureTracker loginFailureTracker;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @BeforeEach
    void seedUserRoleAndCountFailures() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
        when(loginFailureTracker.recordFailure(anyString(), anyString(), any()))
                .thenReturn(new LoginFailureTracker.LoginFailureOutcome(1, 1, Duration.ZERO, null));
    }

    @Test
    void aSuspendedAccountGetsAShortReadOnlySessionWithoutARefreshToken() throws Exception {
        String email = uniqueEmail("appeal-web");
        UUID userId = suspendedAccount(email);
        long epoch = authService.sessionEpoch(userId);

        String body = mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist(HttpHeaders.SET_COOKIE))
                .andReturn().getResponse().getContentAsString();

        JsonNode response = objectMapper.readTree(body);
        assertThat(response.path("accessToken").asText()).isNotBlank();
        assertThat(Instant.parse(response.path("accessTokenExpiresAt").asText())).isAfter(Instant.now());
        assertThat(response.has("refreshToken")).isFalse();
        assertThat(response.has("refreshTokenExpiresAt")).isTrue();
        assertThat(response.get("refreshTokenExpiresAt").isNull()).isTrue();
        assertThat(response.has("csrfToken")).isFalse();
        assertThat(response.path("user").path("status").asText()).isEqualTo("SUSPENDED");

        JsonNode claims = claims(response.path("accessToken").asText());
        assertThat(claims.path("sub").asText()).isEqualTo(userId.toString());
        assertThat(audiences(claims)).containsExactly("parkio-appeal");
        assertThat(claims.path("scope").asText()).isEqualTo("appeal");
        assertThat(claims.path("roles").isArray()).isTrue();
        assertThat(claims.path("roles")).isEmpty();
        assertThat(claims.path("status").asText()).isEqualTo("SUSPENDED");
        assertThat(claims.path("session_epoch").asLong()).isEqualTo(epoch);
        assertThat(claims.path("exp").asLong() - claims.path("iat").asLong()).isEqualTo(Duration.ofMinutes(15).toSeconds());
        assertThat(claims.has("sid")).isFalse();
        // No session was started: nothing can be refreshed with it.
        assertThat(refreshTokens.countActiveForUser(userId, Instant.now())).isZero();
    }

    @Test
    void theMobileAppGetsTheSameAnswerWithNoRefreshTokenInTheBody() throws Exception {
        String email = uniqueEmail("appeal-mobile");
        suspendedAccount(email);

        mockMvc.perform(appealSession(email, PASSWORD).header(MOBILE_HEADER, "mobile"))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist(HttpHeaders.SET_COOKIE))
                .andExpect(jsonPath("$.accessToken").isNotEmpty())
                .andExpect(jsonPath("$.refreshToken").doesNotExist())
                .andExpect(jsonPath("$.user.status").value("SUSPENDED"));
    }

    @Test
    void anActiveAccountIsToldItIsNotSuspended() throws Exception {
        String email = uniqueEmail("appeal-active");
        UUID userId = registerAndVerify(email);

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_SUSPENDED"))
                .andExpect(header().doesNotExist(HttpHeaders.SET_COOKIE));
        assertThat(refreshTokens.countActiveForUser(userId, Instant.now())).isZero();
    }

    @Test
    void aWrongPasswordIsRefusedAsAtSignInAndCountsOnTheSameBudget() throws Exception {
        String email = uniqueEmail("appeal-wrong");
        suspendedAccount(email);

        mockMvc.perform(appealSession(email, "wrong-password").header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
        verify(loginFailureTracker).admit(eq(email), anyString(), any());
        verify(loginFailureTracker).recordFailure(eq(email), anyString(), any());
    }

    @Test
    void anUnknownAddressIsRefusedLikeAWrongPassword() throws Exception {
        String email = uniqueEmail("appeal-unknown");

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_CREDENTIALS"));
        verify(loginFailureTracker).recordFailure(eq(email), anyString(), any());
    }

    @Test
    void anUnverifiedAccountIsToldToVerifyItsAddress() throws Exception {
        String email = uniqueEmail("appeal-unverified");
        authService.register(new RegisterCommand(email, PASSWORD));

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ACCOUNT_NOT_VERIFIED"));
    }

    @Test
    void aBannedAccountGetsNoAppealSession() throws Exception {
        String email = uniqueEmail("appeal-banned");
        seedAccount(email, AuthUserStatus.BANNED);

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("USER_NOT_ACTIVE"));
    }

    @Test
    void anAccountBeingErasedGetsNoAppealSession() throws Exception {
        String email = uniqueEmail("appeal-erasing");
        seedAccount(email, AuthUserStatus.ERASURE_IN_PROGRESS);

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("USER_NOT_ACTIVE"));
    }

    @Test
    void aThrottledAttemptIsToldWhenToRetry() throws Exception {
        String email = uniqueEmail("appeal-throttled");
        suspendedAccount(email);
        when(loginFailureTracker.admit(eq(email), anyString(), any())).thenReturn(Duration.ofSeconds(42));

        mockMvc.perform(appealSession(email, PASSWORD).header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string(HttpHeaders.RETRY_AFTER, "42"))
                .andExpect(jsonPath("$.code").value("RATE_LIMITED"));
    }

    @Test
    void refreshingASessionTheSuspensionEndedSaysTheAccountIsNotActive() throws Exception {
        Instant suspendedAt = Instant.now();
        UUID userId = seedAccount(uniqueEmail("refresh-suspended"), AuthUserStatus.SUSPENDED, suspendedAt);
        String endedBySuspension = endedSession(userId, RefreshTokenRevocationReason.ADMIN_REVOKED, suspendedAt);

        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content("{\"refreshToken\":\"%s\"}".formatted(endedBySuspension)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("USER_NOT_ACTIVE"));
    }

    @Test
    void aSessionEndedBeforeTheSuspensionIsStillRefusedAsInvalid() throws Exception {
        Instant suspendedAt = Instant.now();
        UUID userId = seedAccount(uniqueEmail("refresh-ended-before"), AuthUserStatus.SUSPENDED, suspendedAt);
        String signedOut = endedSession(userId, RefreshTokenRevocationReason.LOGOUT, suspendedAt.minusSeconds(60));

        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content("{\"refreshToken\":\"%s\"}".formatted(signedOut)))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"));
    }

    private MockHttpServletRequestBuilder appealSession(String email, String password) {
        return post(APPEAL_SESSION)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .contentType("application/json")
                .content("{\"email\":\"%s\",\"password\":\"%s\"}".formatted(email, password));
    }

    private UUID suspendedAccount(String email) {
        return seedAccount(email, AuthUserStatus.SUSPENDED, Instant.now());
    }

    /** A session of the account that ended at {@code endedAt}; returns its refresh token. */
    private String endedSession(UUID userId, RefreshTokenRevocationReason reason, Instant endedAt) {
        String raw = "ended-session-" + UUID.randomUUID();
        RefreshToken token = RefreshToken.issueRoot(userId, refreshTokenHasher.hash(raw),
                endedAt.plus(Duration.ofDays(30)), endedAt.minus(Duration.ofHours(1)));
        token.revoke(reason, endedAt);
        refreshTokens.save(token);
        return raw;
    }

    private UUID registerAndVerify(String email) {
        clearInvocations(emailVerificationSender);
        authService.register(new RegisterCommand(email, PASSWORD));
        ArgumentCaptor<String> tokenCaptor = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeastOnce()).sendVerificationLink(eq(email), tokenCaptor.capture(), any());
        return authService.verifyEmail(new VerifyEmailCommand(tokenCaptor.getValue())).id();
    }

    private UUID seedAccount(String email, AuthUserStatus status) {
        return seedAccount(email, status, Instant.now());
    }

    /** A verified account in {@code status} since {@code statusChangedAt}. */
    private UUID seedAccount(String email, AuthUserStatus status, Instant statusChangedAt) {
        UUID userId = UUID.randomUUID();
        authUsers.save(new AuthUser(userId, email, passwordHasher.hash(PASSWORD), status, statusChangedAt,
                Set.of(roleRepository.findByName(RoleName.USER).orElseThrow()),
                statusChangedAt.minus(Duration.ofDays(1)), null));
        return userId;
    }

    private JsonNode claims(String jwt) throws Exception {
        return objectMapper.readTree(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]));
    }

    private static List<String> audiences(JsonNode claims) {
        JsonNode aud = claims.path("aud");
        List<String> values = new ArrayList<>();
        if (aud.isArray()) {
            aud.forEach(value -> values.add(value.asText()));
        } else if (aud.isTextual()) {
            values.add(aud.asText());
        }
        return values;
    }

    private static String uniqueEmail(String prefix) {
        return prefix + "-" + UUID.randomUUID() + "@example.com";
    }
}
