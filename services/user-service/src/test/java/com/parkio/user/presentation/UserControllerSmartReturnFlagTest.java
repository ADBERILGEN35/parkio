package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.command.UpdateSmartReturnSettingsCommand;
import com.parkio.user.domain.UserPreference;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class UserControllerSmartReturnFlagTest {

    private static final String USER_ID_HEADER = "X-User-Id";
    private static final UUID USER_ID = UUID.fromString("0b8f6c3a-0000-0000-0000-000000000021");

    @Test
    void smartReturnEndpointIsHiddenWhenFeatureFlagIsOff() throws Exception {
        UserApplicationService userService = mock(UserApplicationService.class);

        mvc(userService, false)
                .perform(get("/api/v1/users/me/smart-return").header(USER_ID_HEADER, USER_ID))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SMART_RETURN_DISABLED"));

        verify(userService, never()).getMySmartReturn(USER_ID);
    }

    @Test
    void smartReturnEndpointWorksWhenFeatureFlagIsOn() throws Exception {
        UserApplicationService userService = mock(UserApplicationService.class);
        when(userService.getMySmartReturn(USER_ID)).thenReturn(UserPreference.createDefault(UUID.randomUUID()));

        mvc(userService, true)
                .perform(get("/api/v1/users/me/smart-return").header(USER_ID_HEADER, USER_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.enabled").value(false))
                .andExpect(jsonPath("$.reminderLeadMinutes").value(UserPreference.DEFAULT_SMART_RETURN_LEAD_MINUTES))
                .andExpect(jsonPath("$.todayStatus").value("UNKNOWN"));

        verify(userService).getMySmartReturn(USER_ID);
    }

    @Test
    void smartReturnResponseCarriesTheLocalDayOfTodaysPlan() throws Exception {
        UserPreference preference = UserPreference.createDefault(UUID.randomUUID());
        preference.updateSmartReturnSettings(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15);
        // 18:30 on the 30th in Istanbul (#717).
        preference.answerLeftByCar(Instant.parse("2026-11-30T15:30:00Z"), Instant.parse("2026-11-30T05:00:00Z"),
                ZoneId.of("Europe/Istanbul"));
        UserApplicationService userService = mock(UserApplicationService.class);
        when(userService.getMySmartReturn(USER_ID)).thenReturn(preference);

        mvc(userService, true)
                .perform(get("/api/v1/users/me/smart-return").header(USER_ID_HEADER, USER_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.todayStatus").value("LEFT_BY_CAR"))
                .andExpect(jsonPath("$.todayExpectedReturnAt").value("2026-11-30T15:30:00Z"))
                .andExpect(jsonPath("$.todayDate").value("2026-11-30"));
    }

    @Test
    void aReturnMoreThanSevenDaysAheadIsRefusedLikeTheOtherReturnTimeErrors() throws Exception {
        // The service answers with the real domain, at 07:30 on 1 December in Istanbul (#780).
        UserApplicationService userService = mock(UserApplicationService.class);
        when(userService.markSmartReturnLeftByCar(eq(USER_ID), any())).thenAnswer(invocation -> {
            UserPreference preference = UserPreference.createDefault(UUID.randomUUID());
            preference.updateSmartReturnSettings(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15);
            SmartReturnReturnTimeCommand command = invocation.getArgument(1);
            preference.answerLeftByCar(command.expectedReturnAt(), Instant.parse("2026-12-01T04:30:00Z"),
                    ZoneId.of("Europe/Istanbul"));
            return preference;
        });

        mvc(userService, true)
                .perform(post("/api/v1/users/me/smart-return/today/left-by-car")
                        .header(USER_ID_HEADER, USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"expectedReturnAt\":\"2026-12-08T04:30:01Z\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.message").value("expectedReturnAt must be at most 7 days ahead"));
    }

    @Test
    void clearHomeIsPassedToTheServiceAndOldRequestsDoNotClear() throws Exception {
        UserApplicationService userService = mock(UserApplicationService.class);
        when(userService.updateMySmartReturnSettings(eq(USER_ID), any()))
                .thenReturn(UserPreference.createDefault(UUID.randomUUID()));
        MockMvc mvc = mvc(userService, true);

        mvc.perform(put("/api/v1/users/me/smart-return/settings")
                        .header(USER_ID_HEADER, USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":false,\"clearHome\":true}"))
                .andExpect(status().isOk());
        mvc.perform(put("/api/v1/users/me/smart-return/settings")
                        .header(USER_ID_HEADER, USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":false,\"homeLatitude\":null,\"homeLongitude\":null}"))
                .andExpect(status().isOk());

        ArgumentCaptor<UpdateSmartReturnSettingsCommand> commands =
                ArgumentCaptor.forClass(UpdateSmartReturnSettingsCommand.class);
        verify(userService, times(2)).updateMySmartReturnSettings(eq(USER_ID), commands.capture());
        assertThat(commands.getAllValues()).extracting(UpdateSmartReturnSettingsCommand::clearHome)
                .containsExactly(true, false);
    }

    private static MockMvc mvc(UserApplicationService userService, boolean enabled) {
        Clock clock = Clock.fixed(Instant.parse("2026-06-09T00:00:00Z"), ZoneOffset.UTC);
        return MockMvcBuilders.standaloneSetup(new UserController(userService, enabled))
                .setControllerAdvice(new GlobalExceptionHandler(clock))
                .build();
    }
}
