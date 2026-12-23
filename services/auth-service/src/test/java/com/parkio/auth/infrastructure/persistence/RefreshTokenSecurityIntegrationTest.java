package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.cookie;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.MockMvc;
import org.mockito.ArgumentCaptor;

@SpringBootTest
@AutoConfigureMockMvc
class RefreshTokenSecurityIntegrationTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private RefreshTokenRepository refreshTokens;

    @Autowired
    private RefreshTokenHasher refreshTokenHasher;

    @Autowired
    private RoleJpaRepository roles;

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private LoginFailureTracker loginFailureTracker;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @BeforeEach
    void seedUserRole() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
    }

    @Test
    void loginSetsHttpOnlySecureSameSiteRefreshCookiesWithoutJsonRefreshToken() throws Exception {
        String email = "login-cookie-" + UUID.randomUUID() + "@example.com";
        registerAndVerify(email);

        mockMvc.perform(post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .contentType("application/json")
                        .content("""
                                {"email":"%s","password":"StrongerPass123"}
                                """.formatted(email)))
                .andExpect(status().isOk())
                .andExpect(cookie().exists("parkio_refresh"))
                .andExpect(cookie().httpOnly("parkio_refresh", true))
                .andExpect(cookie().secure("parkio_refresh", true))
                .andExpect(header().stringValues(
                        "Set-Cookie",
                        org.hamcrest.Matchers.hasItems(
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("parkio_refresh="),
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/refresh-token"),
                                        org.hamcrest.Matchers.containsString("HttpOnly"),
                                        org.hamcrest.Matchers.containsString("Secure"),
                                        org.hamcrest.Matchers.containsString("SameSite=Strict")),
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("parkio_refresh="),
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/logout"),
                                        org.hamcrest.Matchers.containsString("HttpOnly"),
                                        org.hamcrest.Matchers.containsString("Secure"),
                                        org.hamcrest.Matchers.containsString("SameSite=Strict")))))
                .andExpect(jsonPath("$.accessToken").isString())
                .andExpect(jsonPath("$.refreshToken").doesNotExist());
    }

    @Test
    void refreshReadsCookieRotatesAndSetsNewCookie() throws Exception {
        AuthResult initial = registerVerifiedAndLogin(
                "cookie-refresh-" + UUID.randomUUID() + "@example.com");

        Csrf csrf = csrf();
        MvcResult result = mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .header("X-XSRF-TOKEN", csrf.token())
                        .cookie(new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken()), csrf.cookie()))
                .andExpect(status().isOk())
                .andExpect(cookie().exists("parkio_refresh"))
                .andExpect(jsonPath("$.accessToken").isString())
                .andExpect(jsonPath("$.refreshToken").doesNotExist())
                .andReturn();

        String rotatedCookie = result.getResponse().getCookie("parkio_refresh").getValue();
        assertThat(rotatedCookie).isNotEqualTo(initial.refreshToken());
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(initial.refreshToken())))
                .get()
                .extracting(RefreshToken::revokedReason)
                .isEqualTo(RefreshTokenRevocationReason.ROTATED);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(rotatedCookie))).isPresent();
    }

    @Test
    void logoutClearsCookieAndRevokesCurrentRefreshToken() throws Exception {
        AuthResult initial = registerVerifiedAndLogin(
                "logout-cookie-" + UUID.randomUUID() + "@example.com");

        Csrf csrf = csrf();
        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .header("X-XSRF-TOKEN", csrf.token())
                        .cookie(new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken()), csrf.cookie()))
                .andExpect(status().isNoContent())
                .andExpect(header().stringValues(
                        "Set-Cookie",
                        org.hamcrest.Matchers.hasItems(
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("parkio_refresh="),
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/refresh-token"),
                                        org.hamcrest.Matchers.containsString("Max-Age=0")),
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("parkio_refresh="),
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/logout"),
                                        org.hamcrest.Matchers.containsString("Max-Age=0")))));

        RefreshToken token = refreshTokens.findByTokenHash(refreshTokenHasher.hash(initial.refreshToken()))
                .orElseThrow();
        assertThat(token.isRevoked()).isTrue();
        assertThat(token.revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
    }

    @Test
    void missingRefreshCookieReturns401() throws Exception {
        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"));
    }

    @Test
    void crossSiteRefreshAndLogoutAreRejected() throws Exception {
        AuthResult initial = registerVerifiedAndLogin(
                "cross-site-" + UUID.randomUUID() + "@example.com");
        jakarta.servlet.http.Cookie cookie = new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken());

        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "https://evil.example")
                        .cookie(cookie))
                .andExpect(status().isForbidden());

        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "https://evil.example")
                        .cookie(cookie))
                .andExpect(status().isForbidden());
    }

    @Test
    void reusedRotatedTokenCommitsFamilyRevocationAndReturnsGenericError() throws Exception {
        AuthResult initial = registerVerifiedAndLogin("reuse-" + UUID.randomUUID() + "@example.com");
        AuthResult refreshed = authService.refresh(new RefreshTokenCommand(initial.refreshToken()));
        String initialHash = refreshTokenHasher.hash(initial.refreshToken());
        String childHash = refreshTokenHasher.hash(refreshed.refreshToken());
        // The one replay the grace window allows; the presentation below is the second, so it is reuse.
        assertThat(authService.refresh(new RefreshTokenCommand(initial.refreshToken())).refreshToken())
                .isEqualTo(refreshed.refreshToken());

        Csrf csrf = csrf();
        String response = mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .header("X-XSRF-TOKEN", csrf.token())
                        .cookie(new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken()), csrf.cookie()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"))
                .andExpect(jsonPath("$.message").value(AuthErrorCode.INVALID_REFRESH_TOKEN.defaultMessage()))
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(response)
                .doesNotContain(initial.refreshToken())
                .doesNotContain(initialHash)
                .doesNotContain(childHash);

        RefreshToken reused = refreshTokens.findByTokenHash(initialHash).orElseThrow();
        RefreshToken child = refreshTokens.findByTokenHash(childHash).orElseThrow();
        assertThat(reused.isReusedDetected()).isTrue();
        assertThat(child.isRevoked()).isTrue();
        assertThat(child.revokedReason()).isEqualTo(RefreshTokenRevocationReason.REUSE_DETECTED);

        assertThatThrownBy(() -> authService.refresh(new RefreshTokenCommand(refreshed.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(error -> ((AuthException) error).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    /**
     * A rotated token of a family that has already ended (here by an earlier reuse detection) is refused, its
     * cookie dropped, and no other session of the account is ended: replaying it again and again signs nobody out.
     */
    @Test
    void anOldRotatedCookieOfAnEndedFamilyIsDroppedAndSignsNobodyOut() throws Exception {
        String email = "ended-family-" + UUID.randomUUID() + "@example.com";
        AuthResult initial = registerVerifiedAndLogin(email);
        UUID userId = initial.user().id();
        authService.refresh(new RefreshTokenCommand(initial.refreshToken()));
        authService.refresh(new RefreshTokenCommand(initial.refreshToken()));
        assertThatThrownBy(() -> authService.refresh(new RefreshTokenCommand(initial.refreshToken())))
                .isInstanceOf(AuthException.class);
        AuthResult newSession = authService.login(new com.parkio.auth.application.command.LoginCommand(
                email, "StrongerPass123", null));
        long epoch = authService.sessionEpoch(userId);

        for (int i = 0; i < 2; i++) {
            Csrf csrf = csrf();
            mockMvc.perform(post("/api/v1/auth/refresh-token")
                            .header("X-Gateway-Auth", GATEWAY_SECRET)
                            .header("Origin", "http://localhost:5173")
                            .header("X-XSRF-TOKEN", csrf.token())
                            .cookie(new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken()),
                                    csrf.cookie()))
                    .andExpect(status().isUnauthorized())
                    .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"))
                    .andExpect(header().stringValues("Set-Cookie", org.hamcrest.Matchers.hasItem(
                            org.hamcrest.Matchers.allOf(
                                    org.hamcrest.Matchers.containsString("Path=/api/v1/auth/refresh-token"),
                                    org.hamcrest.Matchers.containsString("Max-Age=0")))));
        }

        assertThat(authService.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(authService.refresh(new RefreshTokenCommand(newSession.refreshToken())).refreshToken())
                .isNotBlank();
    }

    /** A cookie the server will not accept again is dropped, or the browser would send it on every page load. */
    @Test
    void refusedCookieRefreshClearsTheRefreshCookies() throws Exception {
        AuthResult initial = registerVerifiedAndLogin("refused-cookie-" + UUID.randomUUID() + "@example.com");
        authService.logout(new com.parkio.auth.application.command.LogoutCommand(initial.refreshToken()));

        Csrf csrf = csrf();
        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .header("X-XSRF-TOKEN", csrf.token())
                        .cookie(new jakarta.servlet.http.Cookie("parkio_refresh", initial.refreshToken()), csrf.cookie()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"))
                .andExpect(header().stringValues(
                        "Set-Cookie",
                        org.hamcrest.Matchers.hasItems(
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/refresh-token"),
                                        org.hamcrest.Matchers.containsString("Max-Age=0")),
                                org.hamcrest.Matchers.allOf(
                                        org.hamcrest.Matchers.containsString("Path=/api/v1/auth/logout"),
                                        org.hamcrest.Matchers.containsString("Max-Age=0")))));
    }

    @Test
    void staleRefreshTokenUpdateFailsOptimisticLocking() {
        // Not a fixed date: the clean-up of this context deletes tokens that expired more than 30 days ago.
        Instant now = Instant.now();
        RefreshToken saved = refreshTokens.save(RefreshToken.issueRoot(
                UUID.randomUUID(),
                "optimistic-" + UUID.randomUUID(),
                now.plus(Duration.ofDays(30)),
                now));
        RefreshToken firstReader = refreshTokens.findByTokenHash(saved.tokenHash()).orElseThrow();
        RefreshToken secondReader = refreshTokens.findByTokenHash(saved.tokenHash()).orElseThrow();

        firstReader.revoke(RefreshTokenRevocationReason.ROTATED, now);
        refreshTokens.save(firstReader);
        secondReader.revoke(RefreshTokenRevocationReason.ROTATED, now);

        assertThatThrownBy(() -> refreshTokens.save(secondReader))
                .isInstanceOf(ObjectOptimisticLockingFailureException.class);
    }

    private AuthResult registerVerifiedAndLogin(String email) {
        registerAndVerify(email);
        return authService.login(new com.parkio.auth.application.command.LoginCommand(email, "StrongerPass123", null));
    }

    private void registerAndVerify(String email) {
        clearInvocations(emailVerificationSender);
        authService.register(new RegisterCommand(email, "StrongerPass123"));
        ArgumentCaptor<String> tokenCaptor = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeastOnce()).sendVerificationLink(eq(email), tokenCaptor.capture(), any());
        authService.verifyEmail(new VerifyEmailCommand(tokenCaptor.getValue()));
    }

    /** The cookie-transport CSRF token and its HttpOnly cookie, as the web client obtains them (CodeQL #7). */
    private record Csrf(String token, jakarta.servlet.http.Cookie cookie) {
    }

    private Csrf csrf() throws Exception {
        MvcResult result = mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/v1/auth/csrf")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173"))
                .andExpect(status().isOk())
                .andReturn();
        String body = result.getResponse().getContentAsString();
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("\"token\"\\s*:\\s*\"([^\"]+)\"").matcher(body);
        assertThat(m.find()).as("csrf body: %s", body).isTrue();
        String token = m.group(1);
        jakarta.servlet.http.Cookie cookie = result.getResponse().getCookie("XSRF-TOKEN");
        assertThat(cookie).isNotNull();
        assertThat(cookie.getValue()).isEqualTo(token);
        return new Csrf(token, cookie);
    }
}
