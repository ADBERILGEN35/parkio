package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.parkio.auth.infrastructure.security.JwtService;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * #687 (PROF-06): the admin console's correlation search runs here, on the whole audit log
 * before paging. The web console used to filter only the page it had loaded, so an event on
 * any other page could not be found.
 */
@SpringBootTest
@AutoConfigureMockMvc
class AdminAuditCorrelationSearchHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    // Meets the password policy (12+ characters, upper, lower, digit) with a low-entropy literal.
    private static final String PASSWORD = "Aaaaaaaaaaaa1";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    private UUID admin;
    private String adminToken;

    @BeforeEach
    void setUp() {
        for (RoleName name : RoleName.values()) {
            if (roles.findByName(name).isEmpty()) {
                roles.save(new RoleEntity(UUID.randomUUID(), name));
            }
        }
        admin = UUID.randomUUID();
        adminToken = token(admin, RoleName.ADMIN);
    }

    @Test
    void correlationIdIsMatchedAcrossTheWholeLogBeforePaging() throws Exception {
        UUID target = registeredUser();
        String older = "corr-older-" + UUID.randomUUID();
        String newer = "corr-newer-" + UUID.randomUUID();
        revokeSessions(target, older);
        revokeSessions(target, newer);

        // One event per page: unfiltered, the two events take two pages.
        JsonNode unfiltered = audit(get("/api/v1/admin/audit-events")
                .param("targetResourceId", target.toString())
                .param("size", "1"));
        assertThat(unfiltered.path("totalElements").asLong()).isEqualTo(2);
        assertThat(unfiltered.path("totalPages").asLong()).isEqualTo(2);

        // Each id finds its own event on the first page, whichever page it holds unfiltered.
        for (String correlationId : new String[] {older, newer}) {
            JsonNode filtered = audit(get("/api/v1/admin/audit-events")
                    .param("correlationId", correlationId)
                    .param("size", "1"));
            assertThat(filtered.path("totalElements").asLong()).isEqualTo(1);
            assertThat(filtered.path("content")).hasSize(1);
            JsonNode event = filtered.path("content").get(0);
            assertThat(event.path("correlationId").asText()).isEqualTo(correlationId);
            assertThat(event.path("targetResourceId").asText()).isEqualTo(target.toString());
        }
    }

    @Test
    void correlationIdIsAnExactMatchAndBlankMeansNoFilter() throws Exception {
        UUID target = registeredUser();
        String correlationId = "corr-exact-" + UUID.randomUUID();
        revokeSessions(target, correlationId);

        JsonNode prefix = audit(get("/api/v1/admin/audit-events")
                .param("correlationId", correlationId.substring(0, correlationId.length() - 4)));
        assertThat(prefix.path("totalElements").asLong()).isZero();

        JsonNode padded = audit(get("/api/v1/admin/audit-events")
                .param("correlationId", "  " + correlationId + " "));
        assertThat(padded.path("totalElements").asLong()).isEqualTo(1);

        JsonNode blank = audit(get("/api/v1/admin/audit-events")
                .param("targetResourceId", target.toString())
                .param("correlationId", " "));
        assertThat(blank.path("totalElements").asLong()).isEqualTo(1);
    }

    /**
     * #722: the gateway forwards correlation ids of at most 64 characters
     * ({@code CorrelationIdWebFilter}), the width of {@code admin_audit_events.correlation_id} and
     * {@code trace_id} (V20). The longest id it forwards is audited and found.
     */
    @Test
    void theLongestCorrelationIdTheGatewayForwardsIsAuditedAndFound() throws Exception {
        UUID target = registeredUser();
        String prefix = "corr-max-" + UUID.randomUUID();
        String longest = prefix + "x".repeat(64 - prefix.length());
        assertThat(longest).hasSize(64);
        revokeSessions(target, longest);

        JsonNode found = audit(get("/api/v1/admin/audit-events").param("correlationId", longest));
        assertThat(found.path("totalElements").asLong()).isEqualTo(1);
        assertThat(found.path("content").get(0).path("correlationId").asText()).isEqualTo(longest);
    }

    /**
     * #726 review: a caller that bypasses the gateway gets the gateway's 64-character rule too. A
     * longer id is replaced with a generated one, so the admin action is audited instead of failing
     * on the {@code VARCHAR(64)} audit columns.
     */
    @Test
    void aCorrelationIdTooLongForTheAuditColumnsIsReplacedAndTheActionIsAudited() throws Exception {
        UUID target = registeredUser();
        String tooLong = "corr-too-long-" + "x".repeat(51);
        assertThat(tooLong).hasSize(65);
        revokeSessions(target, tooLong);

        JsonNode events = audit(get("/api/v1/admin/audit-events").param("targetResourceId", target.toString()));
        assertThat(events.path("totalElements").asLong()).isEqualTo(1);
        assertThat(events.path("content").get(0).path("correlationId").asText())
                .matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}");
    }

    private void revokeSessions(UUID target, String correlationId) throws Exception {
        MockHttpServletResponse response = mockMvc.perform(admin(post("/api/v1/admin/users/{id}/revoke-sessions", target))
                        .header("X-Correlation-Id", correlationId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"correlation search check\"}"))
                .andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(204);
    }

    private JsonNode audit(MockHttpServletRequestBuilder request) throws Exception {
        MockHttpServletResponse response = mockMvc.perform(admin(request)).andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(200);
        return objectMapper.readTree(response.getContentAsString());
    }

    private MockHttpServletRequestBuilder admin(MockHttpServletRequestBuilder request) {
        return request
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Authorization", "Bearer " + adminToken)
                .header("X-User-Id", admin.toString())
                .header("X-User-Roles", "ADMIN");
    }

    private UUID registeredUser() {
        String email = "audit-search-" + UUID.randomUUID() + "@example.com";
        return authService.register(new RegisterCommand(email, PASSWORD)).user().id();
    }

    private String token(UUID userId, RoleName role) {
        Instant now = Instant.now();
        AuthUser user = new AuthUser(userId, "synthetic-" + userId + "@example.com", "synthetic-hash",
                AuthUserStatus.ACTIVE, null, Set.of(new Role(UUID.randomUUID(), role)), now, null);
        return jwtService.issue(user, null).token();
    }
}
