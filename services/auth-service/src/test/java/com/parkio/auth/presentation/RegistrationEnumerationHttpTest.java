package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.PasswordResetLimiter;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * D-D1 over HTTP (open registration): a registered address and a new one get the same answer; D-D5: the optional
 * display name is validated like the profile's; C12: the public reset-link check.
 */
@SpringBootTest
@AutoConfigureMockMvc
class RegistrationEnumerationHttpTest {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private AuthApplicationService auth;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @MockitoBean
    private AccountExistsNoticeSender accountExistsNoticeSender;

    @MockitoBean
    private PasswordResetEmailSender passwordResetEmailSender;

    /** The reset cooldown lives in Redis, which the tests do not run. */
    @MockitoBean
    private PasswordResetLimiter passwordResetLimiter;

    @BeforeEach
    void seedUserRole() {
        when(passwordResetLimiter.tryAcquire(anyString())).thenReturn(true);
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
    }

    @Test
    void aRegisteredAddressGetsTheAnswerOfANewOne() throws Exception {
        String registered = registerAndVerify(email("member"));
        clearInvocations(emailVerificationSender, accountExistsNoticeSender);
        String fresh = email("fresh");

        MockHttpServletResponse existing = register(Map.of("email", registered, "password", PASSWORD));
        MockHttpServletResponse created = register(Map.of("email", fresh, "password", PASSWORD));

        assertThat(existing.getStatus()).isEqualTo(201).isEqualTo(created.getStatus());
        assertThat(existing.getHeaderNames()).containsExactlyInAnyOrderElementsOf(created.getHeaderNames());
        JsonNode existingBody = objectMapper.readTree(existing.getContentAsString());
        JsonNode createdBody = objectMapper.readTree(created.getContentAsString());
        assertThat(withoutUserIdAndEmail(existingBody)).isEqualTo(withoutUserIdAndEmail(createdBody));
        assertThat(fieldNames(existingBody.path("user"))).isEqualTo(fieldNames(createdBody.path("user")));
        assertThat(existingBody.path("user").path("id").asText()).isNotBlank();
        assertThat(existingBody.path("user").path("email").asText()).isEqualTo(registered);
        verify(accountExistsNoticeSender).sendAccountExistsNotice(eq(registered), any());
        verify(emailVerificationSender, never()).sendVerificationLink(eq(registered), anyString(), any());
        verify(emailVerificationSender).sendVerificationLink(eq(fresh), anyString(), any());
    }

    @Test
    void theDisplayNameIsValidatedLikeTheProfiles() throws Exception {
        Map<String, Object> tooShort = new HashMap<>(Map.of("email", email("short"), "password", PASSWORD));
        tooShort.put("displayName", "A");
        Map<String, Object> tooLong = new HashMap<>(Map.of("email", email("long"), "password", PASSWORD));
        tooLong.put("displayName", "N".repeat(51));
        Map<String, Object> fine = new HashMap<>(Map.of("email", email("fine"), "password", PASSWORD));
        fine.put("displayName", "Ada Lovelace");

        assertThat(register(tooShort).getStatus()).isEqualTo(400);
        assertThat(register(tooLong).getStatus()).isEqualTo(400);
        assertThat(register(fine).getStatus()).isEqualTo(201);
    }

    @Test
    void theResetLinkCheckIsPublicAndUsesNoLink() throws Exception {
        String member = registerAndVerify(email("check"));
        auth.forgotPassword(new ForgotPasswordCommand(member));
        ArgumentCaptor<String> link = ArgumentCaptor.forClass(String.class);
        verify(passwordResetEmailSender).sendResetLink(eq(member), link.capture(), any());

        assertThat(check(link.getValue()).getStatus()).isEqualTo(204);
        assertThat(check(link.getValue()).getStatus()).isEqualTo(204);
        MockHttpServletResponse unknown = check("not-a-reset-link");
        assertThat(unknown.getStatus()).isEqualTo(400);
        assertThat(objectMapper.readTree(unknown.getContentAsString()).path("code").asText())
                .isEqualTo("INVALID_RESET_TOKEN");
        MockHttpServletResponse missing = mockMvc.perform(post("/api/v1/auth/reset-password/check")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andReturn().getResponse();
        assertThat(missing.getStatus()).isEqualTo(400);
        assertThat(objectMapper.readTree(missing.getContentAsString()).path("code").asText())
                .isEqualTo("INVALID_RESET_TOKEN");
    }

    private MockHttpServletResponse check(String token) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/reset-password/check")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("token", token))))
                .andReturn().getResponse();
    }

    private String registerAndVerify(String email) {
        clearInvocations(emailVerificationSender);
        auth.register(new RegisterCommand(email, PASSWORD));
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender).sendVerificationLink(eq(email), token.capture(), any());
        auth.verifyEmail(new VerifyEmailCommand(token.getValue()));
        return email;
    }

    private MockHttpServletResponse register(Map<String, ?> body) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/register")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andReturn().getResponse();
    }

    private JsonNode withoutUserIdAndEmail(JsonNode body) {
        JsonNode copy = body.deepCopy();
        ((com.fasterxml.jackson.databind.node.ObjectNode) copy.path("user")).remove(List.of("id", "email"));
        return copy;
    }

    private static List<String> fieldNames(JsonNode node) {
        List<String> names = new ArrayList<>();
        node.fieldNames().forEachRemaining(names::add);
        Collections.sort(names);
        return names;
    }

    private static String email(String label) {
        return "register-" + label + "-" + UUID.randomUUID() + "@example.com";
    }
}
