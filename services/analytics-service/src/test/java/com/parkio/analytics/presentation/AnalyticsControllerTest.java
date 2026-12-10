package com.parkio.analytics.presentation;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.analytics.application.AnalyticsApplicationService;
import com.parkio.analytics.application.result.OverviewView;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.mock.http.MockHttpInputMessage;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Verifies the header-based RBAC gate on the controller: platform analytics is
 * ADMIN-only (moderators and ordinary users are denied), while personal analytics is
 * owner-scoped. Standalone MockMvc with a mocked application service — no Spring
 * context, no DB.
 */
class AnalyticsControllerTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-06-08T12:00:00Z"), ZoneOffset.UTC);

    private AnalyticsApplicationService service;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = mock(AnalyticsApplicationService.class);
        mockMvc = MockMvcBuilders.standaloneSetup(new AnalyticsController(service))
                .setControllerAdvice(new GlobalExceptionHandler(CLOCK))
                .build();
    }

    @Test
    void platformOverviewDeniedForOrdinaryUser() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/overview").header("X-User-Roles", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        verify(service, never()).getOverview();
    }

    @Test
    void platformOverviewDeniedForModerator() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/overview").header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        verify(service, never()).getOverview();
    }

    @Test
    void platformOverviewDeniedWhenRolesHeaderMissing() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/overview"))
                .andExpect(status().isForbidden());
        verify(service, never()).getOverview();
    }

    @Test
    void platformOverviewAllowedForAdmin() throws Exception {
        when(service.getOverview()).thenReturn(new OverviewView(0, 0, 0, 0, 0, 0, 0));

        mockMvc.perform(get("/api/v1/analytics/overview").header("X-User-Roles", "USER,ADMIN"))
                .andExpect(status().isOk());
    }

    @Test
    void platformMetricsDeniedForModerator() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/metrics").header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isForbidden());
        verify(service, never()).getMetrics();
    }

    @Test
    void userCanReadOwnAnalytics() throws Exception {
        UUID userId = UUID.randomUUID();
        when(service.getUserAnalytics(userId)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/analytics/users/" + userId).header("X-User-Id", userId.toString()))
                .andExpect(status().isOk());
    }

    @Test
    void userCannotReadAnotherUsersAnalytics() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/users/" + UUID.randomUUID())
                        .header("X-User-Id", UUID.randomUUID().toString()))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }
    @Test
    void dailyPassesTheRequestedRange() throws Exception {
        when(service.getDailySnapshots(LocalDate.parse("2026-05-01"), LocalDate.parse("2026-05-31")))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/analytics/daily?from=2026-05-01&to=2026-05-31").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk());
        verify(service).getDailySnapshots(LocalDate.parse("2026-05-01"), LocalDate.parse("2026-05-31"));
    }

    @Test
    void dailyWithoutARangeLeavesTheDefaultToTheService() throws Exception {
        when(service.getDailySnapshots(null, null)).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/analytics/daily").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk());
        verify(service).getDailySnapshots(null, null);
    }

    @Test
    void anInvertedDailyRangeIsABadRequestNamingTheParameter() throws Exception {
        when(service.getDailySnapshots(LocalDate.parse("2026-05-31"), LocalDate.parse("2026-05-01")))
                .thenThrow(new com.parkio.analytics.domain.exception.AnalyticsException(
                        com.parkio.analytics.domain.exception.AnalyticsErrorCode.INVALID_REQUEST,
                        "from must not be after to", "from"));

        mockMvc.perform(get("/api/v1/analytics/daily?from=2026-05-31&to=2026-05-01").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("from"))
                .andExpect(jsonPath("$.fieldErrors[0].message").value("from must not be after to"));
    }

    @Test
    void aTooLongDailyRangeIsABadRequestNamingTheParameter() throws Exception {
        when(service.getDailySnapshots(LocalDate.parse("2025-01-01"), LocalDate.parse("2026-05-01")))
                .thenThrow(new com.parkio.analytics.domain.exception.AnalyticsException(
                        com.parkio.analytics.domain.exception.AnalyticsErrorCode.INVALID_REQUEST,
                        "The range may cover at most 366 days", "from"));

        mockMvc.perform(get("/api/v1/analytics/daily?from=2025-01-01&to=2026-05-01").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("from"))
                .andExpect(jsonPath("$.fieldErrors[0].message").value("The range may cover at most 366 days"));
    }

    @Test
    void pointsRefundsAreAdminOnlyAndPassTheRange() throws Exception {
        when(service.getDailyPointsRefunds(LocalDate.parse("2026-05-01"), null)).thenReturn(List.of(
                new com.parkio.analytics.domain.DailyPointsRefunds(LocalDate.parse("2026-05-02"), 1, 20, 2, 25)));

        mockMvc.perform(get("/api/v1/analytics/points-refunds?from=2026-05-01").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].date").value("2026-05-02"))
                .andExpect(jsonPath("$[0].penaltyRefunds").value(1))
                .andExpect(jsonPath("$[0].penaltyRefundPoints").value(20))
                .andExpect(jsonPath("$[0].rewardReversals").value(2))
                .andExpect(jsonPath("$[0].rewardReversalPoints").value(25));
        mockMvc.perform(get("/api/v1/analytics/points-refunds").header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isForbidden());
    }

    @Test
    void anInternalIllegalArgumentStaysAServerErrorWithoutItsMessage() throws Exception {
        when(service.getMetrics()).thenThrow(new IllegalArgumentException("internal detail"));

        mockMvc.perform(get("/api/v1/analytics/metrics").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
                .andExpect(jsonPath("$.message").value("An unexpected error occurred."));
    }

    @Test
    void aMalformedDateIsABadRequest() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/daily?from=yesterday").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("from"))
                .andExpect(jsonPath("$.fieldErrors[0].message").value("must be a date in the form yyyy-MM-dd"));
        mockMvc.perform(get("/api/v1/analytics/daily?to=2026-02-30").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors[0].field").value("to"));
    }

    @Test
    void aMalformedPathIdIsABadRequest() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/users/not-a-uuid").header("X-User-Id", UUID.randomUUID().toString()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    @Test
    void anUnknownPathIsNotFound() throws Exception {
        mockMvc.perform(get("/api/v1/analytics/does-not-exist").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("NOT_FOUND"));
    }

    @Test
    void aWrongMethodIsMethodNotAllowed() throws Exception {
        mockMvc.perform(post("/api/v1/analytics/overview").header("X-User-Roles", "ADMIN"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("METHOD_NOT_ALLOWED"));
    }

    @Test
    void anUnreadableBodyIsABadRequest() {
        HttpMessageNotReadableException unreadable = new HttpMessageNotReadableException(
                "JSON parse error", new MockHttpInputMessage(new byte[0]));
        org.assertj.core.api.Assertions.assertThat(new org.springframework.web.method.annotation.ExceptionHandlerMethodResolver(
                GlobalExceptionHandler.class).resolveMethodByThrowable(unreadable).getName())
                .isEqualTo("handleBadParam");
        var response = new GlobalExceptionHandler(CLOCK).handleBadParam(unreadable);

        org.assertj.core.api.Assertions.assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        org.assertj.core.api.Assertions.assertThat(response.getBody().code()).isEqualTo("MALFORMED_REQUEST");
    }
}
