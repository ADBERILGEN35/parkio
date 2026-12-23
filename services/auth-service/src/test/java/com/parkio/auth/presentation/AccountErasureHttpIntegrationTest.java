package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = "parkio.privacy.account-erasure.enabled=true")
class AccountErasureHttpIntegrationTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String PASSWORD = "StrongerPass123";
    private static final String WEB_ORIGIN = "http://localhost:5173";
    private static final String REFRESH_COOKIE = "parkio_refresh";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AuthApplicationService authApplicationService;

    @Autowired
    private AccountErasureApplicationService erasure;

    @Autowired
    private AuthUserRepository users;

    @Autowired
    private RoleJpaRepository roles;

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
    void anonymousDeleteIsDenied() throws Exception {
        mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void internalAckWithoutGatewaySecretIsDenied() throws Exception {
        mockMvc.perform(post("/internal/erasure/acks")
                        .contentType("application/json")
                        .content("{}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void forgedUserHeaderCannotEraseAnotherAccount() throws Exception {
        String victimEmail = registerAndVerify("victim-" + UUID.randomUUID() + "@example.com");
        String attackerEmail = registerAndVerify("attacker-" + UUID.randomUUID() + "@example.com");
        String attackerToken = accessToken(attackerEmail);

        mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + attackerToken)
                        .header("X-User-Id", "00000000-0000-4000-8000-000000000099")
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isAccepted());

        mockMvc.perform(post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .contentType("application/json")
                        .content(credentials(victimEmail)))
                .andExpect(status().isOk());
    }

    /** CL-F15 v2: the erasure request removes the account's login-throttle state (the Spring-wired hook). */
    @Test
    void deletionForgetsTheLoginThrottleStateOfTheAccount() throws Exception {
        String email = registerAndVerify("erase-throttle-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);

        mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + access)
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isAccepted());

        org.mockito.Mockito.verify(loginFailureTracker).forgetAccount(email);
    }

    /** Best effort: a failing throttle store does not fail or change the erasure request. */
    @Test
    void aFailingThrottleStoreDoesNotFailTheDeletion() throws Exception {
        String email = registerAndVerify("erase-throttle-down-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);
        org.mockito.Mockito.doThrow(new IllegalStateException("throttle store unavailable"))
                .when(loginFailureTracker).forgetAccount(org.mockito.ArgumentMatchers.anyString());

        mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + access)
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.status").value("IN_PROGRESS"));
    }

    /** #563: the deletion request checks the password on the throttle of the gateway-resolved client. */
    @Test
    void deletionAdmitsTheGatewayResolvedClient() throws Exception {
        String email = registerAndVerify("erase-client-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);
        clearInvocations(loginFailureTracker);

        MockHttpServletResponse response = deleteAccount(access, "2001:DB8:5:6::7", PASSWORD);

        assertThat(response.getStatus()).isEqualTo(202);
        verify(loginFailureTracker).admit(eq(email), eq("2001:db8:5:6:0:0:0:0/64"), any(Instant.class));
        verify(loginFailureTracker, never()).recordFailure(anyString(), anyString(), any(Instant.class));
        verify(loginFailureTracker, never()).clearAfterSuccess(anyString(), anyString());
        verify(loginFailureTracker).forgetAccount(email);
    }

    /**
     * D-D7 and D-D2: a wrong password is answered like change-password's (400 CURRENT_PASSWORD_INCORRECT, not the
     * 401 that tells a signed-in client its session ended); a request the throttle refuses says how long to wait
     * (429 RATE_LIMITED). The refused attempt is not counted and starts no erasure.
     */
    @Test
    void aWrongPasswordIsRefusedLikeChangePasswordAndAThrottledOneSaysWait() throws Exception {
        String email = registerAndVerify("erase-throttled-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);
        when(loginFailureTracker.recordFailure(eq(email), eq("198.51.100.23"), any(Instant.class)))
                .thenReturn(new LoginFailureTracker.LoginFailureOutcome(1, 1, Duration.ZERO, null));
        when(loginFailureTracker.admit(eq(email), eq("198.51.100.24"), any(Instant.class)))
                .thenReturn(Duration.ofSeconds(30));

        MockHttpServletResponse wrong = deleteAccount(access, "198.51.100.23", "wrong-password");
        MockHttpServletResponse throttled = deleteAccount(access, "198.51.100.24", PASSWORD);

        assertThat(wrong.getStatus()).isEqualTo(400);
        assertThat(wrong.getHeader("Retry-After")).isNull();
        assertThat(errorWithoutRequestFields(wrong).path("code").asText()).isEqualTo("CURRENT_PASSWORD_INCORRECT");
        assertThat(throttled.getStatus()).isEqualTo(429);
        assertThat(throttled.getHeader("Retry-After")).isEqualTo("30");
        assertThat(errorWithoutRequestFields(throttled).path("code").asText()).isEqualTo("RATE_LIMITED");
        verify(loginFailureTracker).recordFailure(eq(email), eq("198.51.100.23"), any(Instant.class));
        verify(loginFailureTracker, never()).recordFailure(eq(email), eq("198.51.100.24"), any(Instant.class));
        verify(loginFailureTracker, never()).forgetAccount(anyString());
        assertThat(users.findByEmail(email).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    /**
     * The answer can arrive after another account has signed in on the browser. Expiring the refresh cookie would
     * then sign that account out, as #1080 found for the other requests that end every session.
     */
    @Test
    void theDeletionAnswerLeavesTheBrowsersRefreshCookieAlone() throws Exception {
        MockHttpServletResponse signedIn =
                webSignIn(registerAndVerify("erase-cookie-" + UUID.randomUUID() + "@example.com"));

        MockHttpServletResponse deleted = deleteFromTheWeb(signedIn);

        assertThat(deleted.getStatus()).isEqualTo(202);
        assertThat(deleted.getHeaders("Set-Cookie")).noneMatch(cookie -> cookie.startsWith(REFRESH_COOKIE + "="));
    }

    /** The cookie left behind is worthless: the next page load or sign-out of that browser drops it. */
    @Test
    void theCookieADeletionLeavesBehindIsRefusedAndDropped() throws Exception {
        MockHttpServletResponse signedIn =
                webSignIn(registerAndVerify("erase-cookie-left-" + UUID.randomUUID() + "@example.com"));
        assertThat(deleteFromTheWeb(signedIn).getStatus()).isEqualTo(202);

        MockHttpServletResponse refreshed = withTheCookieOf(signedIn, "/api/v1/auth/refresh-token");
        MockHttpServletResponse signedOut = withTheCookieOf(signedIn, "/api/v1/auth/logout");

        assertThat(refreshed.getStatus()).isEqualTo(401);
        assertThat(errorWithoutRequestFields(refreshed).path("code").asText()).isEqualTo("INVALID_REFRESH_TOKEN");
        assertThat(signedOut.getStatus()).isEqualTo(204);
        for (MockHttpServletResponse answer : List.of(refreshed, signedOut)) {
            assertThat(answer.getHeaders("Set-Cookie").stream()
                    .filter(cookie -> cookie.startsWith(REFRESH_COOKIE + "=")))
                    .hasSize(2)
                    .allSatisfy(cookie -> assertThat(cookie).startsWith(REFRESH_COOKIE + "=;").contains("Max-Age=0"));
        }
    }

    /** D-D7: with no deletion requested the status is NONE (it was 404 USER_NOT_FOUND). */
    @Test
    void theStatusWithoutARequestIsNone() throws Exception {
        String email = registerAndVerify("erase-none-" + UUID.randomUUID() + "@example.com");

        mockMvc.perform(get("/api/v1/account/deletion-status")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + accessToken(email)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("NONE"));
    }

    @Test
    void deletionLocksLoginUntilAllParticipantsAckThenCompletes() throws Exception {
        String email = registerAndVerify("erase-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);

        String body = mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + access)
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
                .andReturn()
                .getResponse()
                .getContentAsString();
        JsonNode deletion = objectMapper.readTree(body);
        UUID requestId = UUID.fromString(deletion.get("erasureRequestId").asText());

        mockMvc.perform(post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", "http://localhost:5173")
                        .contentType("application/json")
                        .content(credentials(email)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ACCOUNT_ERASURE_IN_PROGRESS"));

        assertThat(erasure.status(users.findByEmail(email).orElseThrow().id()).status())
                .isEqualTo("IN_PROGRESS");
    }

    /**
     * The gateway refuses an access token whose session epoch is not the account's current one. A deletion
     * moves the epoch, so the tokens already issued stop working at once; a repeated request moves nothing.
     */
    @Test
    void deletionOutdatesTheAccessTokensAlreadyIssuedOnce() throws Exception {
        String email = registerAndVerify("erase-epoch-" + UUID.randomUUID() + "@example.com");
        String access = accessToken(email);
        UUID userId = users.findByEmail(email).orElseThrow().id();
        long epochOfTheToken = sessionEpochClaim(access);
        assertThat(authApplicationService.sessionEpoch(userId)).isEqualTo(epochOfTheToken);

        MockHttpServletResponse deleted = deleteAccount(access, "203.0.113.91", PASSWORD);
        long epochAfterDeletion = authApplicationService.sessionEpoch(userId);
        var repeated = erasure.requestDeletion(userId, PASSWORD);

        assertThat(deleted.getStatus()).isEqualTo(202);
        assertThat(epochAfterDeletion).isGreaterThan(epochOfTheToken);
        assertThat(repeated.erasureRequestId().toString())
                .isEqualTo(objectMapper.readTree(deleted.getContentAsString()).get("erasureRequestId").asText());
        assertThat(authApplicationService.sessionEpoch(userId)).isEqualTo(epochAfterDeletion);
    }

    private long sessionEpochClaim(String accessToken) throws Exception {
        byte[] claims = Base64.getUrlDecoder().decode(accessToken.split("\\.")[1]);
        return objectMapper.readTree(claims).get("session_epoch").asLong();
    }

    private String accessToken(String email) throws Exception {
        return field(webSignIn(email), "accessToken");
    }

    /** The answer of a browser's sign-in: tokens in the body, the refresh and CSRF cookies beside it. */
    private MockHttpServletResponse webSignIn(String email) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", WEB_ORIGIN)
                        .contentType("application/json")
                        .content(credentials(email)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse();
    }

    private MockHttpServletResponse deleteFromTheWeb(MockHttpServletResponse signedIn) throws Exception {
        return mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", WEB_ORIGIN)
                        .header("Authorization", "Bearer " + field(signedIn, "accessToken"))
                        .contentType("application/json")
                        .content("{\"password\":\"" + PASSWORD + "\"}"))
                .andReturn()
                .getResponse();
    }

    /** A browser's request to one of the two endpoints that the refresh cookie is sent to. */
    private MockHttpServletResponse withTheCookieOf(MockHttpServletResponse signedIn, String path) throws Exception {
        return mockMvc.perform(post(path)
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Origin", WEB_ORIGIN)
                        .header("X-XSRF-TOKEN", field(signedIn, "csrfToken"))
                        .cookie(signedIn.getCookie(REFRESH_COOKIE), signedIn.getCookie("XSRF-TOKEN")))
                .andReturn()
                .getResponse();
    }

    private String field(MockHttpServletResponse response, String name) throws Exception {
        return objectMapper.readTree(response.getContentAsString()).get(name).asText();
    }

    private MockHttpServletResponse deleteAccount(String accessToken, String clientIp, String password)
            throws Exception {
        return mockMvc.perform(delete("/api/v1/account")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("Authorization", "Bearer " + accessToken)
                        .header("X-Parkio-Client-Ip", clientIp)
                        .contentType("application/json")
                        .content("{\"password\":\"" + password + "\"}"))
                .andReturn()
                .getResponse();
    }

    /** The error body without its per-request fields (trace id, timestamp). */
    private JsonNode errorWithoutRequestFields(MockHttpServletResponse response) throws Exception {
        ObjectNode body = (ObjectNode) objectMapper.readTree(response.getContentAsString());
        body.remove("traceId");
        body.remove("timestamp");
        return body;
    }

    private String registerAndVerify(String email) {
        clearInvocations(emailVerificationSender);
        authApplicationService.register(new RegisterCommand(email, PASSWORD));
        ArgumentCaptor<String> tokenCaptor = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeastOnce()).sendVerificationLink(eq(email), tokenCaptor.capture(), any());
        authApplicationService.verifyEmail(new VerifyEmailCommand(tokenCaptor.getValue()));
        return email;
    }

    private String credentials(String email) {
        return "{\"email\":\"%s\",\"password\":\"%s\"}".formatted(email, PASSWORD);
    }
}
