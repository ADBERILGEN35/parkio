package com.parkio.notification.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * A client mistake is answered with a 4xx in the service's error format, never a 500 INTERNAL_ERROR: a malformed
 * path value, an unknown path, a wrong method, an unreadable body and a body of another content type.
 * Full stack: filters, controller, handler.
 */
@SpringBootTest
@AutoConfigureMockMvc
class RequestErrorMappingHttpTest {

    @Autowired
    private MockMvc mockMvc;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void aPathValueThatIsNotAUuidIsABadRequest() throws Exception {
        mockMvc.perform(signedIn(patch("/api/v1/notifications/not-a-uuid/read")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnknownPathIsNotFound() throws Exception {
        mockMvc.perform(signedIn(get("/api/v1/notifications/me/unknown")))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aWrongMethodIsNotAllowed() throws Exception {
        mockMvc.perform(signedIn(delete("/api/v1/notifications/me")))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void anUnreadableBodyIsABadRequest() throws Exception {
        mockMvc.perform(signedIn(post("/api/v1/notifications/device-token"))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"token\":"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void aBodyThatIsNotJsonIsAnUnsupportedMediaType() throws Exception {
        mockMvc.perform(signedIn(post("/api/v1/notifications/device-token"))
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("a token"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    private MockHttpServletRequestBuilder signedIn(MockHttpServletRequestBuilder request) {
        return request.header("X-Gateway-Auth", gatewaySecret).header("X-User-Id", UUID.randomUUID().toString());
    }
}
