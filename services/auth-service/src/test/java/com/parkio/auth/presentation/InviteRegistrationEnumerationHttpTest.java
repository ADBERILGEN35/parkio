package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.RegistrationInviteService;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * CL-F14.1: in INVITE mode an invalid invite is refused before anything about the address is looked up.
 * D-D1/D-D4: with a valid invite, a registered address is answered like a new one, and the invite is spent only
 * when an account verifies with it.
 */
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = "parkio.registration.mode=invite")
class InviteRegistrationEnumerationHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String PASSWORD = "StrongerPass123";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private RegistrationInviteService invites;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @MockitoBean
    private AccountExistsNoticeSender accountExistsNoticeSender;

    @BeforeEach
    void seedUserRole() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
    }

    @Test
    void invalidInviteGetsTheSameAnswerForRegisteredAndUnknownEmails() throws Exception {
        String registered = email("registered");
        assertThat(register(registered, invites.createInvite("test")).getStatus()).isEqualTo(201);

        for (String invalidInvite : new String[] {"not-a-real-invite-" + UUID.randomUUID(), " "}) {
            MockHttpServletResponse forRegistered = register(registered, invalidInvite);
            MockHttpServletResponse forUnknown = register(email("unknown"), invalidInvite);

            assertThat(forRegistered.getStatus()).isEqualTo(forUnknown.getStatus());
            assertThat(code(forRegistered)).isEqualTo(code(forUnknown));
            assertThat(code(forRegistered)).isIn("REGISTRATION_INVITE_INVALID", "REGISTRATION_INVITE_REQUIRED");
            assertThat(forRegistered.getStatus()).isEqualTo(403);
        }
    }

    /**
     * D-D1 and D-D4 (this test said 409 EMAIL_ALREADY_EXISTS before): with a valid invite, registering a registered
     * address and a new one are indistinguishable: status, headers, body shape, one mail each, and the invite
     * stays unspent and usable. It is spent only when an account verifies with it, once.
     */
    @Test
    void aValidInviteForARegisteredEmailIsAnsweredLikeANewRegistration() throws Exception {
        String registered = email("registered");
        clearInvocations(emailVerificationSender);
        assertThat(register(registered, invites.createInvite("test")).getStatus()).isEqualTo(201);
        ArgumentCaptor<String> firstLink = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender).sendVerificationLink(eq(registered), firstLink.capture(), any());
        assertThat(verifyEmail(firstLink.getValue()).getStatus()).isEqualTo(200);
        clearInvocations(emailVerificationSender, accountExistsNoticeSender);
        String inviteForRegistered = invites.createInvite("test");
        String inviteForNew = invites.createInvite("test");
        String fresh = email("new");

        MockHttpServletResponse existing = register(registered, inviteForRegistered);
        MockHttpServletResponse created = register(fresh, inviteForNew);

        assertThat(existing.getStatus()).isEqualTo(201).isEqualTo(created.getStatus());
        assertThat(existing.getHeaderNames()).containsExactlyInAnyOrderElementsOf(created.getHeaderNames());
        JsonNode existingBody = objectMapper.readTree(existing.getContentAsString());
        JsonNode createdBody = objectMapper.readTree(created.getContentAsString());
        assertThat(fieldNames(existingBody)).isEqualTo(fieldNames(createdBody));
        assertThat(fieldNames(existingBody.path("user"))).isEqualTo(fieldNames(createdBody.path("user")));
        assertThat(existingBody.path("user").path("status")).isEqualTo(createdBody.path("user").path("status"));
        assertThat(existingBody.path("user").path("roles")).isEqualTo(createdBody.path("user").path("roles"));
        verify(accountExistsNoticeSender, times(1)).sendAccountExistsNotice(eq(registered), any());
        verify(emailVerificationSender, never()).sendVerificationLink(eq(registered), anyString(), any());
        verify(emailVerificationSender, times(1)).sendVerificationLink(eq(fresh), anyString(), any());

        // Neither invite was spent: both still admit a registration ...
        assertThat(register(email("first-use"), inviteForRegistered).getStatus()).isEqualTo(201);
        assertThat(register(email("other-use"), inviteForNew).getStatus()).isEqualTo(201);
        // ... and one is spent by the verification of the account that holds it, after which it admits no one.
        ArgumentCaptor<String> link = ArgumentCaptor.forClass(String.class);
        String holder = email("holder");
        assertThat(register(holder, inviteForRegistered).getStatus()).isEqualTo(201);
        verify(emailVerificationSender).sendVerificationLink(eq(holder), link.capture(), any());
        assertThat(verifyEmail(link.getValue()).getStatus()).isEqualTo(200);
        MockHttpServletResponse reuse = register(email("second-use"), inviteForRegistered);
        assertThat(reuse.getStatus()).isEqualTo(403);
        assertThat(code(reuse)).isEqualTo("REGISTRATION_INVITE_INVALID");
    }

    private MockHttpServletResponse verifyEmail(String token) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/verify-email")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("token", token))))
                .andReturn()
                .getResponse();
    }

    private static java.util.List<String> fieldNames(JsonNode node) {
        java.util.List<String> names = new java.util.ArrayList<>();
        node.fieldNames().forEachRemaining(names::add);
        java.util.Collections.sort(names);
        return names;
    }

    private MockHttpServletResponse register(String email, String inviteToken) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/register")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", PASSWORD,
                                "locale", "en",
                                "inviteToken", inviteToken))))
                .andReturn()
                .getResponse();
    }

    private String code(MockHttpServletResponse response) throws Exception {
        return objectMapper.readTree(response.getContentAsString()).path("code").asText();
    }

    private static String email(String label) {
        return "invite-" + label + "-" + UUID.randomUUID() + "@example.com";
    }
}
