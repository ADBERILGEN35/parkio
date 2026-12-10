package com.parkio.auth.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.security.JwtService;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/** A request the service cannot route or bind is the caller's mistake: it is answered 4xx, never 500. */
@SpringBootTest
@AutoConfigureMockMvc
class ClientMistakeHttpTest {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @Test
    void anUnknownPathIsNotFound() throws Exception {
        mockMvc.perform(signedIn(get("/api/v1/auth/does-not-exist"), RoleName.USER))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aKnownPathWithTheWrongMethodIsNotAllowed() throws Exception {
        mockMvc.perform(signedIn(get("/api/v1/auth/change-password"), RoleName.USER))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void aBodyOfAnUnsupportedTypeIsRefusedAsSuch() throws Exception {
        mockMvc.perform(post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("x"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("REQUEST_REJECTED"));
    }

    /** The caller asks for a type the service does not produce. The refusal is JSON all the same. */
    @Test
    void anAnswerTypeTheServiceCannotGiveIsNotAcceptable() throws Exception {
        mockMvc.perform(signedIn(get("/api/v1/admin/users"), RoleName.ADMIN).accept(MediaType.APPLICATION_PDF))
                .andExpect(status().isNotAcceptable())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.code").value("REQUEST_REJECTED"));
    }

    /** The audit column holds 512 characters: a longer reason is a validation error, not "refresh and retry". */
    @Test
    void anAdminReasonLongerThanTheAuditColumnIsAValidationError() throws Exception {
        mockMvc.perform(signedIn(post("/api/v1/admin/users/" + UUID.randomUUID() + "/suspend"), RoleName.ADMIN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"" + "r".repeat(513) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("reason"));
    }

    /** An error is JSON even for a caller that accepts no JSON; it is not lost in a 500. */
    @Test
    void anErrorIsWrittenAsJsonWhateverTheCallerAccepts() throws Exception {
        mockMvc.perform(signedIn(get("/api/v1/admin/users/" + UUID.randomUUID()), RoleName.ADMIN)
                        .accept(MediaType.TEXT_PLAIN))
                .andExpect(status().isNotFound())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.code").value("USER_NOT_FOUND"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "/api/v1/admin/users/not-a-uuid", "/api/v1/admin/users?status=FOO", "/api/v1/admin/users?page=abc"})
    void aValueOfTheWrongTypeIsABadRequest(String path) throws Exception {
        mockMvc.perform(signedIn(get(path), RoleName.ADMIN))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    private MockHttpServletRequestBuilder signedIn(MockHttpServletRequestBuilder request, RoleName role) {
        UUID id = UUID.randomUUID();
        AuthUser user = new AuthUser(id, "synthetic-" + id + "@example.com", "synthetic-hash",
                AuthUserStatus.ACTIVE, null, Set.of(new Role(UUID.randomUUID(), role)), Instant.now(), null);
        return request
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("Authorization", "Bearer " + jwtService.issue(user, null).token());
    }
}
