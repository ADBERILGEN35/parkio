package com.parkio.notification.presentation;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.domain.NotificationStatus;
import com.parkio.notification.domain.NotificationType;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.json.JsonCompareMode;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/**
 * The unread count behind the apps' badges ({@code GET /api/v1/notifications/me/unread-count}): the caller's
 * notifications with any status but READ, all of them, where {@code GET /me} returns only the 50 most recent.
 * Owner-scoped by the gateway-injected {@code X-User-Id}, like the other {@code /me} endpoints. Full stack: real
 * filters, controller, exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationUnreadCountHttpTest {

    private static final Instant NEWEST = Instant.parse("2026-11-30T09:00:00Z");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private NotificationRepository notifications;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    /** How many notifications this test has stored, so each one is a minute older than the one before. */
    private long storedSoFar;

    @Test
    void countsEveryUnreadNotificationOfTheCallerPastTheFiftyTheListReturns() throws Exception {
        String caller = UUID.randomUUID().toString();
        store(caller, NotificationStatus.SENT, 60);
        store(caller, NotificationStatus.PENDING, 3);
        store(caller, NotificationStatus.FAILED, 2);
        store(caller, NotificationStatus.READ, 10);
        store(UUID.randomUUID().toString(), NotificationStatus.SENT, 4);

        unreadCount(caller)
                .andExpect(status().isOk())
                .andExpect(content().json("{\"count\":65}", JsonCompareMode.STRICT));
        mockMvc.perform(get("/api/v1/notifications/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", caller))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(50));
    }

    @Test
    void markingANotificationReadLowersTheCountOnce() throws Exception {
        String caller = UUID.randomUUID().toString();
        List<Notification> unread = store(caller, NotificationStatus.SENT, 2);
        unreadCount(caller).andExpect(jsonPath("$.count").value(2));

        for (int attempt = 0; attempt < 2; attempt++) {
            mockMvc.perform(patch("/api/v1/notifications/{id}/read", unread.get(0).id())
                            .header("X-Gateway-Auth", gatewaySecret)
                            .header("X-User-Id", caller))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.status").value("READ"));

            unreadCount(caller).andExpect(jsonPath("$.count").value(1));
        }
    }

    @Test
    void aCallerWithoutNotificationsHasNone() throws Exception {
        unreadCount(UUID.randomUUID().toString())
                .andExpect(status().isOk())
                .andExpect(content().json("{\"count\":0}", JsonCompareMode.STRICT));
    }

    @Test
    void withoutAValidCallerIdTheCountIsRefused() throws Exception {
        mockMvc.perform(get("/api/v1/notifications/me/unread-count")
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));

        unreadCount("not-a-uuid")
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    @Test
    void outsideTheGatewayTheCountIsRefused() throws Exception {
        mockMvc.perform(get("/api/v1/notifications/me/unread-count")
                        .header("X-User-Id", UUID.randomUUID().toString()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"));
    }

    private ResultActions unreadCount(String userId) throws Exception {
        return mockMvc.perform(get("/api/v1/notifications/me/unread-count")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", userId));
    }

    /** {@code count} notifications of the user in that status, a minute apart, older than any stored before. */
    private List<Notification> store(String userId, NotificationStatus status, int count) {
        List<Notification> stored = new ArrayList<>();
        for (int index = 0; index < count; index++) {
            Instant createdAt = NEWEST.minusSeconds(60L * (storedSoFar++));
            stored.add(notifications.save(new Notification(UUID.randomUUID(), UUID.fromString(userId),
                    NotificationType.SYSTEM, NotificationChannel.IN_APP, "Parkio", "Parkio", status, createdAt,
                    status == NotificationStatus.READ ? createdAt.plusSeconds(30) : null, null)));
        }
        return stored;
    }
}
