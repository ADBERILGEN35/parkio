package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.command.RegisterDeviceTokenCommand;
import com.parkio.notification.application.port.InboxEventRepository;
import com.parkio.notification.application.port.NotificationDeliveryAttemptRepository;
import com.parkio.notification.application.port.OutboxEventAppender;
import com.parkio.notification.domain.DevicePlatform;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationChannel;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * #666, consumer side of the {@code NotificationsSwitchChanged} contract, through the real consumer,
 * application service, delivery service, JPA mapping and H2. The shared fixture (the payload
 * user-service's producer test checks) turns the user's pushes off, and a later event turns them
 * back on.
 *
 * <p>user-service is unreachable throughout: its base URL points at a closed port. The in-app
 * notification still falls back to the default locale, and the push decision never calls user-service.
 *
 * <p>Two ports are stubbed for H2. The inbox claim is PostgreSQL SQL ({@code ON CONFLICT}), so it
 * claims each event id once here; {@code InboxEventRepositoryAdapterConcurrencyIT} covers the real one.
 * The outbox append is stubbed because H2's generated schema has a 255-character payload column
 * (PostgreSQL's is {@code TEXT}).
 */
@SpringBootTest
@TestPropertySource(properties = "parkio.notification.user-service.base-url=http://127.0.0.1:9")
@Transactional
class NotificationsSwitchConsumerFlowTest {

    @Autowired
    private UserProfileKafkaConsumer consumer;

    @Autowired
    private NotificationApplicationService notifications;

    @Autowired
    private NotificationDeliveryAttemptRepository attempts;

    @Autowired
    private ObjectMapper objectMapper;

    @MockitoBean
    private InboxEventRepository inbox;

    @MockitoBean
    private OutboxEventAppender outbox;

    @BeforeEach
    void claimEachEventOnce() {
        Set<UUID> claimed = new HashSet<>();
        when(inbox.tryClaim(any(), any(), any())).thenAnswer(call -> claimed.add(call.getArgument(0)));
    }

    @Test
    void theSharedEventStopsPushesAndALaterOneRestoresThemWhileUserServiceIsDown() throws Exception {
        JsonNode switchedOff = objectMapper.readTree(UserProfileKafkaConsumerTest.sharedFixture().toFile());
        UUID user = UUID.fromString(switchedOff.get("authUserId").asText());
        notifications.registerDeviceToken(
                new RegisterDeviceTokenCommand(user, "ExponentPushToken[switch-flow]", DevicePlatform.ANDROID));
        Acknowledgment ack = mock(Acknowledgment.class);

        consumer.onMessage(UserProfileKafkaConsumerTest.record("NotificationsSwitchChanged", switchedOff, objectMapper),
                "NotificationsSwitchChanged", ack);

        assertThat(notifications.getMyPreferences(user).pushEnabled()).isFalse();
        Notification muted = notifications.createSmartReturnPrompt(user);
        assertThat(muted.title()).isNotBlank();
        assertThat(attempts.existsByNotificationIdAndChannel(muted.id(), NotificationChannel.PUSH)).isFalse();

        ObjectNode switchedOn = switchedOff.deepCopy();
        switchedOn.put("eventId", UUID.randomUUID().toString());
        switchedOn.put("notificationsEnabled", true);
        switchedOn.put("occurredAt", "2026-11-30T09:05:00Z");
        consumer.onMessage(UserProfileKafkaConsumerTest.record("NotificationsSwitchChanged", switchedOn, objectMapper),
                "NotificationsSwitchChanged", ack);

        assertThat(notifications.getMyPreferences(user).pushEnabled()).isTrue();
        Notification delivered = notifications.createSmartReturnPrompt(user);
        assertThat(attempts.existsByNotificationIdAndChannel(delivered.id(), NotificationChannel.PUSH)).isTrue();
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }
}
