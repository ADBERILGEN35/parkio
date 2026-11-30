package com.parkio.user.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.UserApplicationService;
import com.parkio.user.application.command.CreateProfileCommand;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;

/**
 * #666, producer side of the notifications-switch contract: the switch both apps write with
 * {@code PATCH /api/v1/users/me/preferences} is the value notification-service reads from
 * {@code GET /internal/users/{id}/notification-settings} before every push. Full stack (real
 * filters, controllers, service and H2 persistence); the consumer side is
 * {@code UserNotificationSwitchClientTest} in notification-service, on the same JSON.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationSwitchContractTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserApplicationService userService;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void theSwitchTheAppsWriteIsTheOneNotificationServiceReads() throws Exception {
        UUID user = UUID.randomUUID();
        userService.createProfile(new CreateProfileCommand(user, "switch-" + user + "@parkio.test", "Switch", null, null));

        readSwitch(user, "{\"notificationsEnabled\":true}");

        writeSwitch(user, false);
        readSwitch(user, "{\"notificationsEnabled\":false}");

        writeSwitch(user, true);
        readSwitch(user, "{\"notificationsEnabled\":true}");
    }

    private void writeSwitch(UUID user, boolean enabled) throws Exception {
        mockMvc.perform(patch("/api/v1/users/me/preferences")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", user.toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"notificationsEnabled\":" + enabled + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.notificationsEnabled").value(enabled));
    }

    private void readSwitch(UUID user, String expectedJson) throws Exception {
        mockMvc.perform(get("/internal/users/{id}/notification-settings", user)
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isOk())
                .andExpect(content().json(expectedJson, JsonCompareMode.STRICT));
    }
}
