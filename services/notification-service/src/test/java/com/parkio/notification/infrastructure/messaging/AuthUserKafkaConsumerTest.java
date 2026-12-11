package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.UserSessionsRevokedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the auth.user → notification consumer (C23): dispatch, ignore, ack. */
class AuthUserKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final NotificationApplicationService service = mock(NotificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final AuthUserKafkaConsumer consumer = new AuthUserKafkaConsumer(service, objectMapper);

    /** C23's payload: one session ended, and every session (endedSessionId null). */
    @Test
    void dispatchesUserSessionsRevokedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        ObjectNode one = objectMapper.createObjectNode();
        one.put("eventId", eventId.toString());
        one.put("userId", userId.toString());
        one.put("reason", "ADMIN_ENDED_ONE");
        one.put("endedSessionId", sessionId.toString());
        one.put("occurredAt", "2026-12-10T12:00:00.123456Z");
        ObjectNode every = objectMapper.createObjectNode();
        every.put("eventId", UUID.randomUUID().toString());
        every.put("userId", userId.toString());
        every.put("reason", "A_REASON_ADDED_LATER");
        every.putNull("endedSessionId");
        every.put("occurredAt", "2026-12-10T12:00:01Z");

        consumer.onMessage(record(userId, "UserSessionsRevoked", one), "UserSessionsRevoked", ack);
        consumer.onMessage(record(userId, "UserSessionsRevoked", every), null, ack);

        ArgumentCaptor<UserSessionsRevokedEvent> captor = ArgumentCaptor.forClass(UserSessionsRevokedEvent.class);
        verify(service, org.mockito.Mockito.times(2)).handleUserSessionsRevoked(captor.capture());
        assertThat(captor.getAllValues().get(0)).isEqualTo(new UserSessionsRevokedEvent(eventId, userId,
                "ADMIN_ENDED_ONE", sessionId, Instant.parse("2026-12-10T12:00:00.123456Z")));
        assertThat(captor.getAllValues().get(1).endedSessionId()).isNull();
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    /** auth-service's other events on the topic ({@code UserRegistered}) are not this service's. */
    @Test
    void ignoresOtherEventTypesButStillAcks() throws Exception {
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());

        consumer.onMessage(record(userId, "UserRegistered", payload), "UserRegistered", ack);

        verify(service, never()).handleUserSessionsRevoked(any());
        verify(ack).acknowledge();
    }

    private ConsumerRecord<String, String> record(UUID userId, String eventType, ObjectNode payload)
            throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", UUID.randomUUID().toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "AuthUser");
        envelope.put("aggregateId", userId.toString());
        envelope.put("occurredAt", "2026-12-10T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>(AuthUserKafkaConsumer.TOPIC, 0, 0L, userId.toString(),
                objectMapper.writeValueAsString(envelope));
    }
}
