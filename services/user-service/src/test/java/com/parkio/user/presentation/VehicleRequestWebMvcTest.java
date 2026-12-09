package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.UpsertVehicleCommand;
import com.parkio.user.domain.UserVehicleProfile;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/** The plate limit applies to the value that is stored: trimmed and upper-cased. */
@WebMvcTest(controllers = UserController.class)
class VehicleRequestWebMvcTest {

    private static final UUID USER_ID = UUID.fromString("00000000-0000-4000-8000-00000000a002");

    @TestConfiguration
    static class FixedClock {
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
    void aPlateThatGrowsPastTheLimitWhenUpperCasedIsAFieldError() throws Exception {
        String plate = "\\u00df".repeat(16);

        mvc.perform(put("/api/v1/users/me/vehicle")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"vehicleType\":\"SEDAN\",\"plate\":\"" + plate + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("plate"));
        verify(userService, never()).upsertMyVehicle(any(), any());
    }

    @Test
    void spacesAroundAFullLengthPlateDoNotCount() throws Exception {
        when(userService.upsertMyVehicle(eq(USER_ID), any())).thenAnswer(invocation -> {
            UpsertVehicleCommand command = invocation.getArgument(1);
            return UserVehicleProfile.create(UUID.randomUUID(), command.vehicleType(), command.plate());
        });

        mvc.perform(put("/api/v1/users/me/vehicle")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"vehicleType\":\"SEDAN\",\"plate\":\"  34abc12345678901  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plate").value("34ABC12345678901"));

        ArgumentCaptor<UpsertVehicleCommand> command = ArgumentCaptor.forClass(UpsertVehicleCommand.class);
        verify(userService).upsertMyVehicle(eq(USER_ID), command.capture());
        assertThat(command.getValue().plate()).isEqualTo("34ABC12345678901");
    }
}
