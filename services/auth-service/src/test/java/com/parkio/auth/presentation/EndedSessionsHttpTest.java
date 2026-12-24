package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.PasswordResetLimiter;
import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import jakarta.servlet.http.Cookie;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * Which session an access token belongs to ({@code sid}), the {@code UserSessionsRevoked} record of sessions that
 * ended, and a sign-out that names the account it expects, through the real filter chain.
 */
@SpringBootTest
@AutoConfigureMockMvc
class EndedSessionsHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String MOBILE_HEADER = "X-Parkio-Client";
    private static final String ALLOWED_ORIGIN = "http://localhost:5173";
    private static final String PASSWORD = "Testtest-testtest-1A";
    private static final String NEW_PASSWORD = "Testtest-testtest-2B";
    private static final String SESSIONS_REVOKED = "UserSessionsRevoked";
    private static final String REFRESH_COOKIE = "parkio_refresh";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private AdminApplicationService adminService;

    @Autowired
    private RefreshTokenRepository refreshTokens;

    @Autowired
    private RefreshTokenHasher refreshTokenHasher;

    @Autowired
    private OutboxEventJpaRepository outboxEvents;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private LoginFailureTracker loginFailureTracker;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @MockitoBean
    private PasswordResetEmailSender passwordResetEmailSender;

    @MockitoBean
    private PasswordResetLimiter passwordResetLimiter;

    @BeforeEach
    void seedUserRole() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
    }

    @Test
    void everyAccessTokenNamesTheSessionItBelongsTo() throws Exception {
        String email = uniqueEmail("sid");
        registerAndVerify(email);

        JsonNode login = mobile("/api/v1/auth/login", credentials(email));
        UUID session = familyOf(login.path("refreshToken").asText());
        assertThat(claims(login.path("accessToken").asText()).path("sid").asText()).isEqualTo(session.toString());

        JsonNode refreshed = mobile("/api/v1/auth/refresh-token", refreshBody(login.path("refreshToken").asText()));
        assertThat(claims(refreshed.path("accessToken").asText()).path("sid").asText()).isEqualTo(session.toString());
    }

    @Test
    void signingOutEverywhereRecordsThatEverySessionEnded() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("everywhere"));
        UUID userId = session.user().id();

        mockMvc.perform(post("/api/v1/auth/logout-all")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .header("Authorization", "Bearer " + session.accessToken()))
                .andExpect(status().isNoContent());

        assertThat(sessionEndEvents(userId)).singleElement().satisfies(event -> {
            assertThat(event.path("eventId").asText()).isNotBlank();
            assertThat(event.path("userId").asText()).isEqualTo(userId.toString());
            assertThat(event.path("reason").asText()).isEqualTo("SIGN_OUT_EVERYWHERE");
            assertThat(event.get("endedSessionId").isNull()).isTrue();
            assertThat(event.path("occurredAt").asText()).isNotBlank();
        });
    }

    @Test
    void signingOutEverywhereIsRecordedAlsoWhenNoSessionWasLeft() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("everywhere-none-left"));
        authService.logout(new LogoutCommand(session.refreshToken()));
        assertThat(sessionEndEvents(session.user().id())).isEmpty();

        authService.logoutAll(session.user().id());

        assertThat(sessionEndEvents(session.user().id())).singleElement()
                .satisfies(event -> assertThat(event.path("reason").asText()).isEqualTo("SIGN_OUT_EVERYWHERE"));
    }

    @Test
    void changingThePasswordRecordsThatEverySessionEnded() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("password-changed"));

        mockMvc.perform(post("/api/v1/auth/change-password")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .header("Authorization", "Bearer " + session.accessToken())
                        .contentType("application/json")
                        .content("{\"currentPassword\":\"%s\",\"newPassword\":\"%s\"}".formatted(PASSWORD, NEW_PASSWORD)))
                .andExpect(status().isNoContent());

        assertThat(sessionEndEvents(session.user().id())).singleElement().satisfies(event -> {
            assertThat(event.path("reason").asText()).isEqualTo("PASSWORD_CHANGED");
            assertThat(event.get("endedSessionId").isNull()).isTrue();
        });
    }

    @Test
    void anOperatorEndingEverySessionIsRecorded() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("admin-all"));

        adminService.revokeAllSessions(UUID.randomUUID(), Set.of("ADMIN"), session.user().id(), "security reset");

        assertThat(sessionEndEvents(session.user().id())).singleElement().satisfies(event -> {
            assertThat(event.path("reason").asText()).isEqualTo("ADMIN_ENDED_ALL");
            assertThat(event.get("endedSessionId").isNull()).isTrue();
        });
    }

    @Test
    void anOperatorEndingOneSessionNamesIt() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("admin-one"));
        RefreshToken token = refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken())).orElseThrow();

        adminService.revokeSession(UUID.randomUUID(), Set.of("ADMIN"), session.user().id(), token.id(), "one device");

        assertThat(sessionEndEvents(session.user().id())).singleElement().satisfies(event -> {
            assertThat(event.path("reason").asText()).isEqualTo("ADMIN_ENDED_ONE");
            assertThat(event.path("endedSessionId").asText()).isEqualTo(token.tokenFamilyId().toString());
        });
    }

    @Test
    void aReplayedRefreshTokenEndsItsSessionAndNamesIt() throws Exception {
        String email = uniqueEmail("reuse");
        UUID userId = registerAndVerify(email);
        String first = mobile("/api/v1/auth/login", credentials(email)).path("refreshToken").asText();
        UUID session = familyOf(first);
        String second = mobile("/api/v1/auth/refresh-token", refreshBody(first)).path("refreshToken").asText();
        mobile("/api/v1/auth/refresh-token", refreshBody(second));

        mockMvc.perform(post("/api/v1/auth/refresh-token")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content(refreshBody(first)))
                .andExpect(status().isUnauthorized());

        assertThat(sessionEndEvents(userId)).singleElement().satisfies(event -> {
            assertThat(event.path("reason").asText()).isEqualTo("REFRESH_TOKEN_REUSE");
            assertThat(event.path("endedSessionId").asText()).isEqualTo(session.toString());
        });
    }

    @Test
    void signingOutOfOneDeviceRecordsNothing() throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("one-device"));

        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content(refreshBody(session.refreshToken())))
                .andExpect(status().isNoContent());

        assertThat(sessionEndEvents(session.user().id())).isEmpty();
    }

    @Test
    void aWebSignOutExpectingAnotherAccountEndsNothingAndKeepsTheCookie() throws Exception {
        AuthResult signedIn = registerVerifiedAndLogin(uniqueEmail("expected-other-web"));
        UUID other = registerAndVerify(uniqueEmail("expected-other-web-b"));

        MvcResult result = mockMvc.perform(webLogout(signedIn, expectedUser(other)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.revoked").value(false))
                .andReturn();

        assertThat(clearsRefreshCookie(result)).isFalse();
        assertThat(tokenOf(signedIn).isRevoked()).isFalse();
    }

    @Test
    void aWebSignOutExpectingTheSameAccountWorksAsBefore() throws Exception {
        AuthResult signedIn = registerVerifiedAndLogin(uniqueEmail("expected-same-web"));

        MvcResult result = mockMvc.perform(webLogout(signedIn, expectedUser(signedIn.user().id())))
                .andExpect(status().isNoContent())
                .andReturn();

        assertThat(clearsRefreshCookie(result)).isTrue();
        assertThat(tokenOf(signedIn).isRevoked()).isTrue();
    }

    @Test
    void aMobileSignOutExpectingAnotherAccountEndsNothing() throws Exception {
        AuthResult signedIn = registerVerifiedAndLogin(uniqueEmail("expected-other-mobile"));
        UUID other = registerAndVerify(uniqueEmail("expected-other-mobile-b"));

        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content("{\"refreshToken\":\"%s\",\"expectedUserId\":\"%s\"}"
                                .formatted(signedIn.refreshToken(), other)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.revoked").value(false));

        assertThat(tokenOf(signedIn).isRevoked()).isFalse();
    }

    @Test
    void aSignOutWithAnEndedSessionWorksAsBeforeWhateverAccountItExpects() throws Exception {
        AuthResult signedIn = registerVerifiedAndLogin(uniqueEmail("expected-ended"));
        authService.logout(new LogoutCommand(signedIn.refreshToken()));

        mockMvc.perform(post("/api/v1/auth/logout")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content("{\"refreshToken\":\"%s\",\"expectedUserId\":\"%s\"}"
                                .formatted(signedIn.refreshToken(), UUID.randomUUID())))
                .andExpect(status().isNoContent());
    }

    /** The web requests that end every session of an account. A browser sends none of them the refresh cookie. */
    private enum EndsEverySession { CHANGE_PASSWORD, LOGOUT_ALL, RESET_PASSWORD }

    /**
     * The answer can arrive after another account has signed in on the browser. Expiring the refresh cookie would
     * then sign that account out, and the request does not show whose cookie the browser holds.
     */
    @ParameterizedTest
    @EnumSource(EndsEverySession.class)
    void endingEverySessionLeavesTheBrowsersCookieAlone(EndsEverySession action) throws Exception {
        AuthResult session = registerVerifiedAndLogin(uniqueEmail("cookie-stays"));

        MvcResult result = mockMvc.perform(fromTheWeb(action, session)).andExpect(status().isNoContent()).andReturn();

        assertThat(result.getResponse().getHeaders(HttpHeaders.SET_COOKIE))
                .noneMatch(cookie -> cookie.startsWith(REFRESH_COOKIE + "="));
        assertThat(tokenOf(session).isRevoked()).isTrue();
    }

    /** The cookie left behind is refused once, by the next page load, which drops it. It ends nothing else. */
    @ParameterizedTest
    @EnumSource(EndsEverySession.class)
    void theCookieLeftBehindIsRefusedAndDroppedAndEndsNothing(EndsEverySession action) throws Exception {
        String email = uniqueEmail("cookie-left");
        AuthResult ended = registerVerifiedAndLogin(email);
        UUID userId = ended.user().id();
        mockMvc.perform(fromTheWeb(action, ended)).andExpect(status().isNoContent());
        String password = action == EndsEverySession.LOGOUT_ALL ? PASSWORD : NEW_PASSWORD;
        AuthResult signedInAgain = authService.login(new LoginCommand(email, password, null));
        long epoch = authService.sessionEpoch(userId);

        MvcResult result = mockMvc.perform(cookieRequest("/api/v1/auth/refresh-token", ended))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("INVALID_REFRESH_TOKEN"))
                .andReturn();

        assertThat(clearsRefreshCookie(result)).isTrue();
        assertThat(tokenOf(signedInAgain).isRevoked()).isFalse();
        assertThat(authService.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(sessionEndEvents(userId)).hasSize(1);
    }

    /** The web app signs its browser out after such an answer: the cookie left behind goes then. */
    @ParameterizedTest
    @EnumSource(EndsEverySession.class)
    void aWebSignOutAfterwardsDropsTheCookieLeftBehind(EndsEverySession action) throws Exception {
        AuthResult ended = registerVerifiedAndLogin(uniqueEmail("cookie-signed-out"));
        mockMvc.perform(fromTheWeb(action, ended)).andExpect(status().isNoContent());

        MvcResult result = mockMvc.perform(webLogout(ended, expectedUser(ended.user().id())))
                .andExpect(status().isNoContent())
                .andReturn();

        assertThat(clearsRefreshCookie(result)).isTrue();
    }

    private MockHttpServletRequestBuilder fromTheWeb(EndsEverySession action, AuthResult session) {
        MockHttpServletRequestBuilder request = switch (action) {
            case CHANGE_PASSWORD -> post("/api/v1/auth/change-password")
                    .header("Authorization", "Bearer " + session.accessToken())
                    .content("{\"currentPassword\":\"%s\",\"newPassword\":\"%s\"}".formatted(PASSWORD, NEW_PASSWORD));
            case LOGOUT_ALL -> post("/api/v1/auth/logout-all")
                    .header("Authorization", "Bearer " + session.accessToken());
            case RESET_PASSWORD -> post("/api/v1/auth/reset-password")
                    .content("{\"token\":\"%s\",\"newPassword\":\"%s\"}"
                            .formatted(resetToken(session.user().email()), NEW_PASSWORD));
        };
        return request
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Origin", ALLOWED_ORIGIN)
                .contentType("application/json");
    }

    private String resetToken(String email) {
        clearInvocations(passwordResetEmailSender);
        when(passwordResetLimiter.tryAcquire(anyString())).thenReturn(true);
        authService.forgotPassword(new ForgotPasswordCommand(email), Runnable::run);
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(passwordResetEmailSender).sendResetLink(eq(email), token.capture(), any());
        return token.getValue();
    }

    private MockHttpServletRequestBuilder webLogout(AuthResult signedIn, String body) throws Exception {
        return cookieRequest("/api/v1/auth/logout", signedIn).contentType("application/json").content(body);
    }

    /** A browser's request to an endpoint that the refresh cookie is sent to. */
    private MockHttpServletRequestBuilder cookieRequest(String path, AuthResult signedIn) throws Exception {
        MvcResult csrf = mockMvc.perform(get("/api/v1/auth/csrf")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", ALLOWED_ORIGIN))
                .andExpect(status().isOk())
                .andReturn();
        String token = objectMapper.readTree(csrf.getResponse().getContentAsString()).get("token").asText();
        return post(path)
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Origin", ALLOWED_ORIGIN)
                .header("X-XSRF-TOKEN", token)
                .cookie(new Cookie(REFRESH_COOKIE, signedIn.refreshToken()), csrf.getResponse().getCookie("XSRF-TOKEN"));
    }

    private static String expectedUser(UUID userId) {
        return "{\"expectedUserId\":\"%s\"}".formatted(userId);
    }

    private static boolean clearsRefreshCookie(MvcResult result) {
        return result.getResponse().getHeaders(HttpHeaders.SET_COOKIE).stream()
                .anyMatch(cookie -> cookie.startsWith(REFRESH_COOKIE + "=;") && cookie.contains("Max-Age=0"));
    }

    private RefreshToken tokenOf(AuthResult session) {
        return refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken())).orElseThrow();
    }

    private UUID familyOf(String rawRefreshToken) {
        return refreshTokens.findByTokenHash(refreshTokenHasher.hash(rawRefreshToken)).orElseThrow().tokenFamilyId();
    }

    private List<JsonNode> sessionEndEvents(UUID userId) throws Exception {
        List<JsonNode> events = new ArrayList<>();
        for (OutboxEventEntity row : outboxEvents.findByAggregateIdAndEventType(userId, SESSIONS_REVOKED)) {
            events.add(objectMapper.readTree(row.getPayload()));
        }
        return events;
    }

    private JsonNode mobile(String path, String body) throws Exception {
        String response = mockMvc.perform(post(path)
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header(MOBILE_HEADER, "mobile")
                        .contentType("application/json")
                        .content(body))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return objectMapper.readTree(response);
    }

    private JsonNode claims(String jwt) throws Exception {
        return objectMapper.readTree(Base64.getUrlDecoder().decode(jwt.split("\\.")[1]));
    }

    private AuthResult registerVerifiedAndLogin(String email) {
        registerAndVerify(email);
        return authService.login(new LoginCommand(email, PASSWORD, null));
    }

    private UUID registerAndVerify(String email) {
        clearInvocations(emailVerificationSender);
        authService.register(new RegisterCommand(email, PASSWORD));
        ArgumentCaptor<String> tokenCaptor = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeastOnce()).sendVerificationLink(eq(email), tokenCaptor.capture(), any());
        return authService.verifyEmail(new VerifyEmailCommand(tokenCaptor.getValue())).id();
    }

    private static String credentials(String email) {
        return "{\"email\":\"%s\",\"password\":\"%s\"}".formatted(email, PASSWORD);
    }

    private static String refreshBody(String refreshToken) {
        return "{\"refreshToken\":\"%s\"}".formatted(refreshToken);
    }

    private static String uniqueEmail(String prefix) {
        return prefix + "-" + UUID.randomUUID() + "@example.com";
    }
}
