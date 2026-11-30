package com.parkio.notification.infrastructure.client;

import com.parkio.notification.application.port.NotificationSwitchPort;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Reads the user's notifications switch from user-service
 * ({@code GET /internal/users/{id}/notification-settings}), the one on/off source for push
 * (#666). Fails closed: if user-service cannot answer, the push is not sent.
 */
@Component
public class UserNotificationSwitchClient implements NotificationSwitchPort {

    private static final Logger log = LoggerFactory.getLogger(UserNotificationSwitchClient.class);

    private final RestClient restClient;

    public UserNotificationSwitchClient(
            RestClient.Builder builder,
            @Value("${parkio.notification.user-service.base-url:http://localhost:8082}")
                    String baseUrl,
            @Value("${parkio.gateway.internal-secret}") String gatewaySecret) {
        this.restClient = builder.baseUrl(baseUrl)
                .defaultHeader("X-Gateway-Auth", gatewaySecret)
                .build();
    }

    @Override
    public boolean notificationsEnabled(UUID userId) {
        try {
            NotificationSettingsResponse body = restClient.get()
                    .uri("/internal/users/{userId}/notification-settings", userId)
                    .retrieve()
                    .body(NotificationSettingsResponse.class);
            return body != null && Boolean.TRUE.equals(body.notificationsEnabled());
        } catch (RestClientException ex) {
            log.warn("Notifications switch unavailable for {}; push not sent: {}",
                    userId, ex.getClass().getSimpleName());
            return false;
        }
    }

    record NotificationSettingsResponse(Boolean notificationsEnabled) {
    }
}
