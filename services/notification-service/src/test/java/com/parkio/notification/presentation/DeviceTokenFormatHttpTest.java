package com.parkio.notification.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/**
 * NOTIF-09 / D-P8: a push token that is neither an Expo push token nor a device push token is refused with the
 * existing validation error (400 {@code VALIDATION_FAILED} on {@code token}). Every form the released apps send is
 * still accepted: the Expo token they register at start, and the device's own FCM or APNs token their token-refresh
 * listener registers as it is. Full stack: real filters, controller, exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class DeviceTokenFormatHttpTest {

    /** Built from repeated parts, so no literal here looks like a real token. */
    private static final String FCM_SHAPED = "fcm-device-token-" + "x".repeat(40) + ":" + "y".repeat(100);
    private static final String APNS_SHAPED = "0123456789abcdef".repeat(4);

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @ParameterizedTest
    @ValueSource(strings = {
            "ExponentPushToken[AbCdEfGhIjKlMnOpQrStUv]",
            "ExpoPushToken[AbCdEfGhIjKlMnOpQrStUv]",
            "ExponentPushToken[it-0f0e0d0c-0b0a-4908-8706-050403020100]",
            "0f0e0d0c-0b0a-4908-8706-050403020100"})
    void acceptsTheExpoForms(String token) throws Exception {
        register(token).andExpect(status().isCreated());
    }

    /** N9: released apps register the device's own token on refresh; refusing it would break them. */
    @ParameterizedTest
    @ValueSource(strings = {"FCM", "APNS"})
    void acceptsTheDeviceTokensReleasedAppsRegisterOnRefresh(String kind) throws Exception {
        register(kind.equals("FCM") ? FCM_SHAPED : APNS_SHAPED).andExpect(status().isCreated());
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "not a push token",
            "ExponentPushToken[]",
            "ExponentPushToken[two words]",
            "ExponentPushToken[unclosed",
            "ExponentPushToken[[nested]]",
            "short-token-1234",
            "<script>alert(1)</script>",
            "token\u0000with-a-control-character-inside-it",
            "ExponentPushToken[t\u00f6ken]"})
    void refusesAMalformedTokenWithTheValidationError(String token) throws Exception {
        register(token)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors[0].field").value("token"));
    }

    private ResultActions register(String token) throws Exception {
        return mockMvc.perform(post("/api/v1/notifications/device-token")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", UUID.randomUUID().toString())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("token", token, "platform", "ANDROID"))));
    }
}
