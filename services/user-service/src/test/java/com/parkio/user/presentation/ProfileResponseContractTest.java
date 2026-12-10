package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.user.application.UserApplicationService;
import com.parkio.user.domain.UserProfile;
import com.parkio.user.domain.UserStatus;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Bean;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * {@code GET /users/me} keeps sending the internal profile id as {@code id}: installed apps validate this answer
 * with a schema that requires the field. Remove the field (and this test) only when those builds are gone.
 */
@WebMvcTest(controllers = UserController.class)
class ProfileResponseContractTest {

    private static final UUID PROFILE_ID = UUID.fromString("00000000-0000-4000-8000-00000000d001");
    private static final UUID AUTH_USER_ID = UUID.fromString("00000000-0000-4000-8000-00000000d002");

    @TestConfiguration
    static class FixedClock {
        @Bean
        Clock clock() {
            return Clock.fixed(Instant.parse("2026-12-10T10:00:00Z"), ZoneOffset.UTC);
        }
    }

    @Autowired
    MockMvc mvc;

    @MockitoBean
    UserApplicationService userService;

    @Value("${parkio.gateway.internal-secret}")
    String gatewaySecret;

    @Test
    void theOwnProfileStillCarriesTheInternalIdNextToTheAccountId() throws Exception {
        when(userService.getMyProfile(eq(AUTH_USER_ID))).thenReturn(new UserProfile(PROFILE_ID, AUTH_USER_ID,
                "driver@example.test", "Synthetic Driver", null, null, UserStatus.ACTIVE, null,
                Instant.parse("2026-12-01T10:00:00Z"), 0L));

        String body = mvc.perform(get("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", AUTH_USER_ID.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(PROFILE_ID.toString()))
                .andExpect(jsonPath("$.authUserId").value(AUTH_USER_ID.toString()))
                .andReturn().getResponse().getContentAsString();

        JsonNode json = new ObjectMapper().readTree(body);
        List<String> fields = new ArrayList<>();
        json.fieldNames().forEachRemaining(fields::add);
        assertThat(fields).containsExactlyInAnyOrder(
                "id", "authUserId", "email", "displayName", "phoneNumber", "city", "status", "createdAt");
    }
}
