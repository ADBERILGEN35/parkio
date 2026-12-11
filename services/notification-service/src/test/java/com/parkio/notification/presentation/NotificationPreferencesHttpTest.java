package com.parkio.notification.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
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

/**
 * #666: push on/off has one writer, the notifications switch in user preferences, so this service's
 * preference API refuses {@code pushEnabled} over HTTP and keeps the other channels editable. Full
 * stack: real filters, controller, exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationPreferencesHttpTest {

    @Autowired
    private MockMvc mockMvc;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void settingPushHereIsRefusedAndTheOtherChannelsStillUpdate() throws Exception {
        String user = UUID.randomUUID().toString();

        mockMvc.perform(patch("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"pushEnabled\":false}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("PUSH_FOLLOWS_NOTIFICATIONS_SWITCH"));

        mockMvc.perform(patch("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"emailEnabled\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emailEnabled").value(false))
                .andExpect(jsonPath("$.pushEnabled").value(true));

        mockMvc.perform(get("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pushEnabled").value(true))
                .andExpect(jsonPath("$.emailEnabled").value(false));
    }

    /**
     * NOTIF-12 / D-H6: Parkio sends no e-mail and the in-app list is never off, so the answer says so whatever a
     * client sends. Installed clients keep both fields and may still send them; a request that does changes nothing.
     */
    @Test
    void theEmailAndInAppFieldsSayWhatIsTrueWhateverIsSent() throws Exception {
        String user = UUID.randomUUID().toString();

        mockMvc.perform(get("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emailEnabled").value(false))
                .andExpect(jsonPath("$.inAppEnabled").value(true));

        mockMvc.perform(patch("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"emailEnabled\":true,\"inAppEnabled\":false}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emailEnabled").value(false))
                .andExpect(jsonPath("$.inAppEnabled").value(true))
                .andExpect(jsonPath("$.pushEnabled").value(true));

        mockMvc.perform(get("/api/v1/notifications/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.emailEnabled").value(false))
                .andExpect(jsonPath("$.inAppEnabled").value(true));
    }
}
