package com.parkio.auth.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.util.Map;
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

/** D-D1's undo switch: {@code parkio.auth.registration.enumeration-safe=false} answers 409 EMAIL_ALREADY_EXISTS again. */
@SpringBootTest(properties = "parkio.auth.registration.enumeration-safe=false")
@AutoConfigureMockMvc
class RegistrationEnumerationOffHttpTest {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private RoleJpaRepository roles;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @BeforeEach
    void seedUserRole() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
    }

    @Test
    void aRegisteredAddressIsRefusedAsBefore() throws Exception {
        String email = "register-off-" + UUID.randomUUID() + "@example.com";
        assertThat(register(email).getStatus()).isEqualTo(201);

        MockHttpServletResponse again = register(email);

        assertThat(again.getStatus()).isEqualTo(409);
        assertThat(objectMapper.readTree(again.getContentAsString()).path("code").asText())
                .isEqualTo("EMAIL_ALREADY_EXISTS");
    }

    private MockHttpServletResponse register(String email) throws Exception {
        return mockMvc.perform(post("/api/v1/auth/register")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                Map.of("email", email, "password", "Testtest-testtest-1A"))))
                .andReturn().getResponse();
    }
}
