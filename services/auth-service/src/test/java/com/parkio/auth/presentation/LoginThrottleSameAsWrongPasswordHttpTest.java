package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.port.EmailVerificationSender;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * With {@code parkio.auth.login.throttle.distinct-response=false} (the undo switch of the decided rule) a
 * throttled sign-in is answered exactly like a wrong password again: 401 INVALID_CREDENTIALS, no Retry-After.
 */
@SpringBootTest(properties = "parkio.auth.login.throttle.distinct-response=false")
@AutoConfigureMockMvc
class LoginThrottleSameAsWrongPasswordHttpTest {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @MockitoBean
    private LoginFailureTracker loginFailureTracker;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @Test
    void aThrottledSignInLooksLikeAWrongPassword() throws Exception {
        String email = "legacy-throttle-" + UUID.randomUUID() + "@example.com";
        when(loginFailureTracker.recordFailure(eq(email), anyString(), any(Instant.class)))
                .thenReturn(new LoginFailureTracker.LoginFailureOutcome(1, 1, Duration.ZERO, null));
        when(loginFailureTracker.admit(eq(email), eq("198.51.100.41"), any(Instant.class)))
                .thenReturn(Duration.ofSeconds(30));

        MockHttpServletResponse wrong = login(email, "198.51.100.40");
        MockHttpServletResponse throttled = login(email, "198.51.100.41");

        assertThat(wrong.getStatus()).isEqualTo(401);
        assertThat(throttled.getStatus()).isEqualTo(401);
        assertThat(throttled.getHeader("Retry-After")).isNull();
        assertThat(body(throttled)).isEqualTo(body(wrong));
        assertThat(body(wrong).path("code").asText()).isEqualTo("INVALID_CREDENTIALS");
    }

    private MockHttpServletResponse login(String email, String clientIp) throws Exception {
        return mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .post("/api/v1/auth/login")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("X-Parkio-Client-Ip", clientIp)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("email", email, "password", "wrong-password"))))
                .andReturn().getResponse();
    }

    private JsonNode body(MockHttpServletResponse response) throws Exception {
        ObjectNode body = (ObjectNode) objectMapper.readTree(response.getContentAsString());
        body.remove("traceId");
        body.remove("timestamp");
        return body;
    }
}
