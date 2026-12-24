package com.parkio.analytics.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.analytics.application.AnalyticsApplicationService;
import com.parkio.analytics.application.event.NotificationCreatedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;

/**
 * A notice that notification-service has written is counted. An event that this consumer does not know is
 * acknowledged, so a wrong name, topic or field would lose the count without a trace.
 */
class NotificationEventsKafkaConsumerTest {

    /** As notification-service writes it: the fields of its NotificationCreatedEvent. */
    private static final String PAYLOAD = """
            {"eventId": "00000000-0000-4000-8000-000000000001",
             "notificationId": "00000000-0000-4000-8000-000000000002",
             "userId": "00000000-0000-4000-8000-000000000003",
             "notificationType": "LEVEL_UP", "channel": "IN_APP",
             "occurredAt": "2026-12-24T09:30:00Z"}
            """;

    // The settings of the ObjectMapper that Spring Boot gives to the consumer.
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final AnalyticsApplicationService service = mock(AnalyticsApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final NotificationEventsKafkaConsumer consumer = new NotificationEventsKafkaConsumer(service, objectMapper);

    @Test
    void readsTheTopicOfTheSender() throws Exception {
        KafkaListener listener = NotificationEventsKafkaConsumer.class
                .getMethod("onMessage", ConsumerRecord.class, String.class, Acknowledgment.class)
                .getAnnotation(KafkaListener.class);

        assertThat(listener.topics()).containsExactly("parkio.notification.notification");
    }

    @Test
    void handsANewNoticeToTheServiceThatCounts() throws Exception {
        consumer.onMessage(record("NotificationCreated"), "NotificationCreated", ack);

        verify(service).handleNotificationCreated(new NotificationCreatedEvent(
                UUID.fromString("00000000-0000-4000-8000-000000000001"),
                UUID.fromString("00000000-0000-4000-8000-000000000002"),
                UUID.fromString("00000000-0000-4000-8000-000000000003"), "LEVEL_UP", "IN_APP",
                Instant.parse("2026-12-24T09:30:00Z")));
        verify(ack).acknowledge();
    }

    @Test
    void takesTheTypeFromTheEnvelopeWhenThereIsNoHeader() throws Exception {
        consumer.onMessage(record("NotificationCreated"), null, ack);

        verify(service).handleNotificationCreated(any());
        verify(ack).acknowledge();
    }

    @Test
    void acknowledgesOtherEventsOfTheTopicWithoutUsingThem() throws Exception {
        consumer.onMessage(record("NotificationRead"), "NotificationRead", ack);

        verifyNoInteractions(service);
        verify(ack).acknowledge();
    }

    @Test
    void leavesAnEventThatFailedToBeDeliveredAgain() {
        doThrow(new IllegalStateException("database unavailable")).when(service).handleNotificationCreated(any());

        assertThatThrownBy(() -> consumer.onMessage(record("NotificationCreated"), "NotificationCreated", ack))
                .isInstanceOf(IllegalStateException.class);
        verify(ack, never()).acknowledge();
    }

    private static ConsumerRecord<String, String> record(String eventType) {
        String envelope = """
                {"eventId": "%s", "eventType": "%s", "aggregateType": "Notification",
                 "aggregateId": "00000000-0000-4000-8000-000000000002",
                 "occurredAt": "2026-12-24T09:30:00Z", "version": 1, "payload": %s}
                """.formatted("00000000-0000-4000-8000-000000000001", eventType, PAYLOAD);
        return new ConsumerRecord<>(
                "parkio.notification.notification", 0, 0L, "00000000-0000-4000-8000-000000000002", envelope);
    }
}
