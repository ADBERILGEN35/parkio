package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AdminAuditEventRepository;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.parkio.auth.infrastructure.security.JwtService;
import com.parkio.auth.infrastructure.web.CorrelationIdFilter;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * What an admin reads in the audit log over HTTP: refused actions as well as done ones, who they were about, what
 * they changed, and the account decisions made on moderation cases.
 */
@SpringBootTest
@AutoConfigureMockMvc
class AdminAuditTrailHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private AuthUserRepository users;

    @Autowired
    private RefreshTokenRepository refreshTokens;

    @Autowired
    private RoleJpaRepository roles;

    @Autowired
    private AdminAuditEventRepository auditEvents;

    @Autowired
    private TransactionTemplate transactions;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    /** The real claim is a PostgreSQL statement, which H2 does not know. */
    @MockitoBean
    private InboxEventRepository inbox;

    private AuthUser admin;
    private AuthUser target;

    @BeforeEach
    void setUp() {
        for (RoleName name : RoleName.values()) {
            if (roles.findByName(name).isEmpty()) {
                roles.save(new RoleEntity(UUID.randomUUID(), name));
            }
        }
        admin = saved("trail-admin", AuthUserStatus.ACTIVE, RoleName.USER, RoleName.ADMIN);
        target = saved("trail-target", AuthUserStatus.ACTIVE, RoleName.USER);
    }

    /** The refused action's own transaction is rolled back; its row is not. */
    @Test
    void aRefusedActionIsInTheLogWithItsErrorCode() throws Exception {
        AuthUser superAdmin = saved("trail-super", AuthUserStatus.ACTIVE, RoleName.SUPER_ADMIN);

        assertThat(change(superAdmin, "/suspend", "{\"reason\":\"not allowed\"}")).isEqualTo(403);

        JsonNode rows = auditOf(superAdmin);
        assertThat(rows).hasSize(1);
        JsonNode row = rows.get(0);
        assertThat(row.path("actionType").asText()).isEqualTo("ADMIN_USER_SUSPENDED");
        assertThat(row.path("result").asText()).isEqualTo("FAILURE");
        assertThat(row.path("reason").asText()).isEqualTo("not allowed");
        assertThat(row.path("actorUserId").asText()).isEqualTo(admin.id().toString());
        assertThat(row.path("details")).isEqualTo(objectMapper.valueToTree(Map.of("errorCode", "FORBIDDEN")));
        assertThat(users.findById(superAdmin.id()).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    /** A reason past the column would fail the insert, and with it the only trace of the attempt. */
    @Test
    void aReasonTooLongForTheLogIsRefusedAndRecordedCut() throws Exception {
        UUID session = UUID.randomUUID();
        MockHttpServletResponse response = mockMvc.perform(asAdmin(delete(
                        "/api/v1/admin/users/{id}/sessions/{session}", target.id(), session))
                        .param("reason", "r".repeat(600)))
                .andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(400);

        JsonNode row = auditOf(target).get(0);
        assertThat(row.path("result").asText()).isEqualTo("FAILURE");
        assertThat(row.path("reason").asText()).isEqualTo("r".repeat(512));
        assertThat(row.path("details").path("sessionId").asText()).isEqualTo(session.toString());
        assertThat(row.path("details").path("errorCode").asText()).isEqualTo("INVALID_ADMIN_ACTION");
    }

    /** Nobody without an admin role can grow the log. */
    @Test
    void aCallerWithoutAnAdminRoleLeavesNoRow() throws Exception {
        MockHttpServletResponse response = mockMvc.perform(as(target, post(
                        "/api/v1/admin/users/{id}/suspend", target.id()))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"x\"}"))
                .andReturn().getResponse();

        assertThat(response.getStatus()).isEqualTo(403);
        assertThat(auditOf(target)).isEmpty();
    }

    @Test
    void aRoleChangeNeedsAReason() throws Exception {
        assertThat(change(target, "/roles", "{\"role\":\"MODERATOR\",\"action\":\"GRANT\"}")).isEqualTo(400);
        assertThat(change(target, "/roles", "{\"role\":\"MODERATOR\",\"action\":\"GRANT\",\"reason\":\"  \"}"))
                .isEqualTo(400);
        assertThat(users.findById(target.id()).orElseThrow().hasRole(RoleName.MODERATOR)).isFalse();

        assertThat(change(target, "/roles",
                "{\"role\":\"MODERATOR\",\"action\":\"GRANT\",\"reason\":\"joins the team\"}")).isEqualTo(204);

        JsonNode row = auditOf(target).get(0);
        assertThat(row.path("reason").asText()).isEqualTo("joins the team");
        assertThat(row.path("actorEmail").asText()).isEqualTo(admin.email());
        assertThat(row.path("targetEmail").asText()).isEqualTo(target.email());
        assertThat(row.path("details")).isEqualTo(objectMapper.valueToTree(Map.of("role", "MODERATOR")));
    }

    /** An erased account has no address any more, and its tombstone is not one to show. */
    @Test
    void theAddressOfAnErasedAccountIsLeftOut() throws Exception {
        assertThat(change(target, "/revoke-sessions", "{\"reason\":\"reset\"}")).isEqualTo(204);
        AuthUser leaving = users.findById(target.id()).orElseThrow();
        leaving.beginErasure(Instant.now());
        users.save(leaving);

        JsonNode row = auditOf(target).get(0);
        assertThat(row.path("targetEmail").isNull()).isTrue();
        assertThat(row.path("actorEmail").asText()).isEqualTo(admin.email());
        assertThat(row.path("details").path("revokedCount").asInt(-1)).isZero();
    }

    @Test
    void aSuspensionDecidedOnAModerationCaseIsInTheLog() throws Exception {
        when(inbox.tryClaim(any(), any(), any())).thenReturn(true);
        UUID caseId = UUID.randomUUID();
        Instant now = Instant.now();
        refreshTokens.save(RefreshToken.issueRoot(
                target.id(), "hash-" + UUID.randomUUID(), now.plus(Duration.ofDays(30)), now));

        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), caseId, target.id(), admin.id(), now, null, "ABUSE_REPORT"));

        JsonNode rows = auditOf(target);
        assertThat(rows).hasSize(1);
        JsonNode row = rows.get(0);
        assertThat(row.path("actionType").asText()).isEqualTo("ADMIN_USER_SUSPENDED");
        assertThat(row.path("result").asText()).isEqualTo("SUCCESS");
        assertThat(row.path("actorEmail").asText()).isEqualTo(admin.email());
        assertThat(row.path("actorRoles").asText()).isEqualTo("ADMIN,USER");
        assertThat(row.path("details")).isEqualTo(objectMapper.valueToTree(Map.of("origin", "MODERATION",
                "caseId", caseId.toString(), "caseReason", "ABUSE_REPORT", "revokedCount", 1)));
    }

    /** An id longer than its columns would fail the insert, and with it the suspension. */
    @Test
    void aCorrelationIdTooLongForTheLogDoesNotStopTheSuspension() throws Exception {
        when(inbox.tryClaim(any(), any(), any())).thenReturn(true);
        MDC.put(CorrelationIdFilter.MDC_KEY, "c".repeat(80));
        try {
            authService.handleUserSuspended(new UserSuspendedEvent(
                    UUID.randomUUID(), UUID.randomUUID(), target.id(), admin.id(), Instant.now(), null, "ABUSE_REPORT"));
        } finally {
            MDC.remove(CorrelationIdFilter.MDC_KEY);
        }

        assertThat(users.findById(target.id()).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(auditOf(target).get(0).path("correlationId").asText()).isEqualTo("c".repeat(64));
    }

    /** The erased account's rows stay, but no longer lead to the moderation case and why it was opened. */
    @Test
    void erasureTakesTheModerationCaseOutOfTheLog() throws Exception {
        when(inbox.tryClaim(any(), any(), any())).thenReturn(true);
        AuthUser other = saved("trail-other", AuthUserStatus.ACTIVE, RoleName.USER);
        for (AuthUser user : new AuthUser[] {target, other}) {
            authService.handleUserSuspended(new UserSuspendedEvent(
                    UUID.randomUUID(), UUID.randomUUID(), user.id(), admin.id(), Instant.now(), null, "ABUSE_REPORT"));
        }
        assertThat(change(target, "/revoke-sessions", "{\"reason\":\"reset\"}")).isEqualTo(204);

        transactions.executeWithoutResult(tx -> auditEvents.forgetModerationCases(target.id()));

        JsonNode rows = auditOf(target);
        assertThat(rows).hasSize(2);
        for (JsonNode row : rows) {
            boolean decision = row.path("actionType").asText().equals("ADMIN_USER_SUSPENDED");
            assertThat(row.path("reason").isNull()).isEqualTo(decision);
            assertThat(row.path("details")).isEqualTo(objectMapper.valueToTree(decision
                    ? Map.of("origin", "MODERATION", "revokedCount", 0) : Map.of("revokedCount", 0)));
        }
        assertThat(auditOf(other).get(0).path("details").path("caseReason").asText()).isEqualTo("ABUSE_REPORT");
    }

    /** moderation-service forgets who decided a case when that account is deleted; the log must not name it either. */
    @Test
    void erasureOfTheModeratorTakesTheCaseOutOfTheirDecisions() throws Exception {
        when(inbox.tryClaim(any(), any(), any())).thenReturn(true);
        AuthUser moderator = saved("trail-moderator", AuthUserStatus.ACTIVE, RoleName.USER, RoleName.MODERATOR);
        authService.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), target.id(), moderator.id(), Instant.now(), null, "ABUSE_REPORT"));

        transactions.executeWithoutResult(tx -> auditEvents.forgetModerationCases(moderator.id()));

        JsonNode row = auditOf(target).get(0);
        assertThat(row.path("actorUserId").asText()).isEqualTo(moderator.id().toString());
        assertThat(row.path("reason").isNull()).isTrue();
        assertThat(row.path("details")).isEqualTo(objectMapper.valueToTree(
                Map.of("origin", "MODERATION", "revokedCount", 0)));
    }

    /** {@code _} and {@code %} are ordinary characters of an address, not wildcards of the search. */
    @Test
    void theAddressSearchTakesWildcardCharactersLiterally() throws Exception {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        saved("a_b" + tag, AuthUserStatus.ACTIVE, RoleName.USER);
        saved("axb" + tag, AuthUserStatus.ACTIVE, RoleName.USER);

        assertThat(foundBy("a_b" + tag)).isEqualTo(1);
        assertThat(foundBy("a%b" + tag)).isZero();
        assertThat(foundBy("b" + tag)).isEqualTo(2);
    }

    private long foundBy(String emailContains) throws Exception {
        MockHttpServletResponse response = mockMvc.perform(asAdmin(get("/api/v1/admin/users"))
                .param("email", emailContains)).andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(200);
        return objectMapper.readTree(response.getContentAsString()).path("totalElements").asLong();
    }

    private int change(AuthUser user, String action, String body) throws Exception {
        return mockMvc.perform(asAdmin(post("/api/v1/admin/users/" + user.id() + action))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andReturn().getResponse().getStatus();
    }

    private JsonNode auditOf(AuthUser user) throws Exception {
        MockHttpServletResponse response = mockMvc.perform(asAdmin(get("/api/v1/admin/audit-events"))
                .param("targetResourceId", user.id().toString())).andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(200);
        return objectMapper.readTree(response.getContentAsString()).path("content");
    }

    private MockHttpServletRequestBuilder asAdmin(MockHttpServletRequestBuilder request) {
        return as(admin, request);
    }

    private MockHttpServletRequestBuilder as(AuthUser user, MockHttpServletRequestBuilder request) {
        return request
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Authorization", "Bearer " + jwtService.issue(user, null).token());
    }

    private AuthUser saved(String name, AuthUserStatus status, RoleName... roleNames) {
        Set<Role> held = new java.util.HashSet<>();
        for (RoleName roleName : roleNames) {
            held.add(roles.findByName(roleName).map(role -> new Role(role.getId(), role.getName())).orElseThrow());
        }
        Instant now = Instant.now();
        return users.save(new AuthUser(UUID.randomUUID(), name + "-" + UUID.randomUUID() + "@example.test",
                "synthetic-hash", status, null, true, now, null, null, null, EmailLocale.TR, 0L, held, now, null));
    }
}
