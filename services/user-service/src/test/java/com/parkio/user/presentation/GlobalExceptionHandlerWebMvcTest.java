package com.parkio.user.presentation;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.infrastructure.persistence.entity.UserPreferenceEntity;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Client mistakes and lost updates are answered with the matching 4xx in the service's error format, not
 * with a 500.
 */
@WebMvcTest(controllers = {UserController.class, InternalUserController.class},
        properties = "parkio.smart-return.enabled=true")
class GlobalExceptionHandlerWebMvcTest {

    private static final String USER_ID = "00000000-0000-4000-8000-00000000a001";

    @TestConfiguration
    static class ExceptionHandlerClock {
        @Bean
        Clock clock() {
            return Clock.fixed(Instant.parse("2026-12-09T10:00:00Z"), ZoneOffset.UTC);
        }
    }

    @Autowired
    MockMvc mvc;

    @MockitoBean
    UserApplicationService userService;

    @Value("${parkio.gateway.internal-secret}")
    String gatewaySecret;

    @Test
    void aPathIdThatIsNotAUuidIsABadRequest() throws Exception {
        mvc.perform(get("/api/v1/users/abc/public-profile")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void aMissingRequiredParameterIsABadRequest() throws Exception {
        mvc.perform(post("/internal/users/smart-return/due-prompts")
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void aMistypedQueryValueIsABadRequest() throws Exception {
        mvc.perform(post("/internal/users/smart-return/due-prompts")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("promptDate", "not-a-date"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnreadableBodyIsABadRequest() throws Exception {
        mvc.perform(patch("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{not json"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnknownPathIsNotFound() throws Exception {
        mvc.perform(get("/api/v1/users/me/nope")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aWrongMethodIsMethodNotAllowed() throws Exception {
        mvc.perform(delete("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(header().string("Allow", containsString("PATCH")))
                .andExpect(header().string("Allow", containsString("GET")))
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void aWrongContentTypeIsUnsupportedMediaType() throws Exception {
        mvc.perform(patch("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID)
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("displayName=Ada"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("UNSUPPORTED_MEDIA_TYPE"));
    }

    @Test
    void aLostUpdateIsAConflict() throws Exception {
        when(userService.updateMyPreferences(eq(UUID.fromString(USER_ID)), any()))
                .thenThrow(new ObjectOptimisticLockingFailureException(UserPreferenceEntity.class, UUID.randomUUID()));

        mvc.perform(patch("/api/v1/users/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"preferredLocale\":\"en\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"));
    }

    @Test
    void aReturnCheckCompletionThatLosesARaceIsAppliedOnASecondTry() throws Exception {
        UUID authUserId = UUID.fromString(USER_ID);
        Instant claimedAt = Instant.parse("2026-12-09T09:55:00Z");
        Instant completedAt = Instant.parse("2026-12-09T09:56:00Z");
        doThrow(new ObjectOptimisticLockingFailureException(UserPreferenceEntity.class, UUID.randomUUID()))
                .doNothing()
                .when(userService).completeSmartReturnCheck(authUserId, claimedAt, true, completedAt);

        mvc.perform(post("/internal/users/smart-return/{id}/return-check-completed", authUserId)
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("claimedAt", claimedAt.toString())
                        .param("notificationSent", "true")
                        .param("completedAt", completedAt.toString()))
                .andExpect(status().isOk());

        verify(userService, times(2)).completeSmartReturnCheck(authUserId, claimedAt, true, completedAt);
    }

    @Test
    void aReturnCheckCompletionThatKeepsLosingIsAConflict() throws Exception {
        UUID authUserId = UUID.fromString(USER_ID);
        Instant completedAt = Instant.parse("2026-12-09T09:56:00Z");
        doThrow(new ObjectOptimisticLockingFailureException(UserPreferenceEntity.class, UUID.randomUUID()))
                .when(userService).completeSmartReturnCheck(authUserId, null, false, completedAt);

        mvc.perform(post("/internal/users/smart-return/{id}/return-check-completed", authUserId)
                        .header("X-Gateway-Auth", gatewaySecret)
                        .param("notificationSent", "false")
                        .param("completedAt", completedAt.toString()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CONFLICT"));
    }
}
