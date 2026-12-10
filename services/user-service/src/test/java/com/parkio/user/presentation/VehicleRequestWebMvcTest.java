package com.parkio.user.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.UpdateProfileCommand;
import com.parkio.user.application.command.UpsertVehicleCommand;
import com.parkio.user.domain.UserProfile;
import com.parkio.user.domain.UserVehicleProfile;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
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

/**
 * The phone and plate rule over HTTP: a value the rule refuses is the validation error installed clients already
 * read (400 {@code VALIDATION_FAILED} with a field error naming the field); an accepted one comes back normalised.
 * The service is mocked and answers through the real domain, which applies the rule.
 */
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

    private void vehiclesThroughTheDomain() {
        when(userService.upsertMyVehicle(eq(USER_ID), any())).thenAnswer(invocation -> {
            UpsertVehicleCommand command = invocation.getArgument(1);
            return UserVehicleProfile.create(UUID.randomUUID(), command.vehicleType(), command.plate());
        });
    }

    @Test
    void aPlateWithMarkupIsAFieldErrorNamingThePlate() throws Exception {
        vehiclesThroughTheDomain();

        mvc.perform(put("/api/v1/users/me/vehicle")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"vehicleType\":\"SEDAN\",\"plate\":\"<b>35A1</b>\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("plate"));
    }

    @Test
    void aPlateIsStoredWithoutSeparatorsAndUpperCased() throws Exception {
        vehiclesThroughTheDomain();

        mvc.perform(put("/api/v1/users/me/vehicle")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"vehicleType\":\"SEDAN\",\"plate\":\"  34 abc-123  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plate").value("34ABC123"));

        ArgumentCaptor<UpsertVehicleCommand> command = ArgumentCaptor.forClass(UpsertVehicleCommand.class);
        verify(userService).upsertMyVehicle(eq(USER_ID), command.capture());
        assertThat(command.getValue().plate()).isEqualTo("  34 abc-123  ");
    }

    @Test
    void aMalformedPhoneNumberIsAFieldErrorNamingThePhoneNumber() throws Exception {
        UserProfile stored = UserProfile.create(USER_ID, null, "Synthetic Driver", null, null,
                Instant.parse("2026-12-01T10:00:00Z"));
        when(userService.updateMyProfile(eq(USER_ID), any())).thenAnswer(invocation -> {
            UpdateProfileCommand command = invocation.getArgument(1);
            stored.update(command.displayName(), command.phoneNumber(), command.city());
            return stored;
        });

        mvc.perform(patch("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"phoneNumber\":\"telefon yok\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("phoneNumber"));

        mvc.perform(patch("/api/v1/users/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", USER_ID.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"phoneNumber\":\"0 (532) 111-22-33\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.phoneNumber").value("05321112233"));
    }

    @Test
    void aNameOrCityWithAControlCharacterIsAFieldErrorNotAServerError() throws Exception {
        UserProfile stored = UserProfile.create(USER_ID, null, "Synthetic Driver", null, null,
                Instant.parse("2026-12-01T10:00:00Z"));
        when(userService.updateMyProfile(eq(USER_ID), any())).thenAnswer(invocation -> {
            UpdateProfileCommand command = invocation.getArgument(1);
            stored.update(command.displayName(), command.phoneNumber(), command.city());
            return stored;
        });

        for (String body : List.of("{\"displayName\":\"Ali\\u0000Veli\"}", "{\"displayName\":\"Ali Veli\\u0007\"}",
                "{\"city\":\"Iz\\u0000mir\"}")) {
            String field = body.contains("city") ? "city" : "displayName";
            mvc.perform(patch("/api/v1/users/me")
                            .header("X-Gateway-Auth", gatewaySecret)
                            .header("X-User-Id", USER_ID.toString())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                    .andExpect(jsonPath("$.fieldErrors[0].field").value(field));
        }
        assertThat(stored.displayName()).isEqualTo("Synthetic Driver");
        assertThat(stored.city()).isNull();
    }
}
