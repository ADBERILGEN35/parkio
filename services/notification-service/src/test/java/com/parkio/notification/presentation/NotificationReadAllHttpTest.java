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
 * "Mark all read" on the server ({@code PATCH /api/v1/notifications/me/read-all}): it marks every unread
 * notification of the caller, past the 50 that {@code GET /me} returns, so the unread count reaches zero. It is
 * owner-scoped by the gateway-injected {@code X-User-Id} and idempotent. Full stack: real filters, controller,
 * exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NotificationReadAllHttpTest {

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
    void marksEveryUnreadNotificationOfTheCallerPastTheFiftyTheListReturns() throws Exception {
        String caller = UUID.randomUUID().toString();
        store(caller, NotificationStatus.SENT, 100);
        store(caller, NotificationStatus.PENDING, 15);
        store(caller, NotificationStatus.FAILED, 5);
        store(caller, NotificationStatus.READ, 10);
        String otherUser = UUID.randomUUID().toString();
        store(otherUser, NotificationStatus.SENT, 4);
        unreadCount(caller).andExpect(jsonPath("$.count").value(120));

        readAll(caller)
                .andExpect(status().isOk())
                .andExpect(content().json("{\"markedRead\":120}", JsonCompareMode.STRICT));

        unreadCount(caller).andExpect(jsonPath("$.count").value(0));
        mockMvc.perform(get("/api/v1/notifications/me")
                        .header("X-Gateway-Auth", gatewaySecret)
                        .header("X-User-Id", caller))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(50))
                .andExpect(jsonPath("$[?(@.status != 'READ')]").isEmpty())
                .andExpect(jsonPath("$[?(@.readAt == null)]").isEmpty());
        unreadCount(otherUser).andExpect(jsonPath("$.count").value(4));
    }

    @Test
    void aSecondCallMarksNothing() throws Exception {
        String caller = UUID.randomUUID().toString();
        store(caller, NotificationStatus.SENT, 3);
        readAll(caller).andExpect(jsonPath("$.markedRead").value(3));

        readAll(caller)
                .andExpect(status().isOk())
                .andExpect(content().json("{\"markedRead\":0}", JsonCompareMode.STRICT));
        unreadCount(caller).andExpect(jsonPath("$.count").value(0));
    }

    @Test
    void aCallerWithNothingUnreadMarksNothing() throws Exception {
        String caller = UUID.randomUUID().toString();
        store(caller, NotificationStatus.READ, 2);

        readAll(caller).andExpect(content().json("{\"markedRead\":0}", JsonCompareMode.STRICT));
        readAll(UUID.randomUUID().toString()).andExpect(content().json("{\"markedRead\":0}", JsonCompareMode.STRICT));
    }

    @Test
    void withoutAValidCallerIdReadAllIsRefused() throws Exception {
        mockMvc.perform(patch("/api/v1/notifications/me/read-all")
                        .header("X-Gateway-Auth", gatewaySecret))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));

        readAll("not-a-uuid")
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    @Test
    void outsideTheGatewayReadAllIsRefused() throws Exception {
        String caller = UUID.randomUUID().toString();
        store(caller, NotificationStatus.SENT, 1);

        mockMvc.perform(patch("/api/v1/notifications/me/read-all")
                        .header("X-User-Id", caller))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"));
        unreadCount(caller).andExpect(jsonPath("$.count").value(1));
    }

    private ResultActions readAll(String userId) throws Exception {
        return mockMvc.perform(patch("/api/v1/notifications/me/read-all")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", userId));
    }

    private ResultActions unreadCount(String userId) throws Exception {
        return mockMvc.perform(get("/api/v1/notifications/me/unread-count")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", userId));
    }

    /** {@code count} notifications of the user in that status, a minute apart, older than any stored before. */
    private void store(String userId, NotificationStatus status, int count) {
        for (int index = 0; index < count; index++) {
            Instant createdAt = NEWEST.minusSeconds(60L * (storedSoFar++));
            notifications.save(new Notification(UUID.randomUUID(), UUID.fromString(userId), NotificationType.SYSTEM,
                    NotificationChannel.IN_APP, "Parkio", "Parkio", status, createdAt,
                    status == NotificationStatus.READ ? createdAt.plusSeconds(30) : null, null));
        }
    }
}
