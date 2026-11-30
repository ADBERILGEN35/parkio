package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/**
 * Unit tests for the user.profile → notification consumer (#666). The payload is the shared fixture
 * {@code docs/architecture/event-fixtures/NotificationsSwitchChanged.json}, which user-service's
 * producer test checks its outbox payload against, so a rename on either side fails a build.
 */
class UserProfileKafkaConsumerTest {

    static final String FIXTURE = "docs/architecture/event-fixtures/NotificationsSwitchChanged.json";

    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final NotificationApplicationService service = mock(NotificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final UserProfileKafkaConsumer consumer = new UserProfileKafkaConsumer(service, objectMapper);

    @Test
    void readsTheSharedNotificationsSwitchEvent() throws Exception {
        JsonNode payload = objectMapper.readTree(sharedFixture().toFile());

        consumer.onMessage(record("NotificationsSwitchChanged", payload, objectMapper), null, ack);

        ArgumentCaptor<NotificationsSwitchChangedEvent> event =
                ArgumentCaptor.forClass(NotificationsSwitchChangedEvent.class);
        verify(service).handleNotificationsSwitchChanged(event.capture());
        assertThat(event.getValue()).isEqualTo(new NotificationsSwitchChangedEvent(
                UUID.fromString("00000000-0000-4000-8000-000000000666"),
                UUID.fromString("00000000-0000-4000-8000-0000000000a1"),
                false,
                Instant.parse("2026-11-30T09:00:00Z")));
        verify(ack).acknowledge();
    }

    @Test
    void ignoresAProfileCreatedEventButStillAcks() throws Exception {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("userProfileId", UUID.randomUUID().toString());
        payload.put("authUserId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-11-30T09:00:00Z");

        consumer.onMessage(record("UserProfileCreated", payload, objectMapper), "UserProfileCreated", ack);

        verify(service, never()).handleNotificationsSwitchChanged(any());
        verify(ack).acknowledge();
    }

    /** The record as user-service's relay publishes it: the envelope around the payload. */
    static ConsumerRecord<String, String> record(String eventType, JsonNode payload, ObjectMapper objectMapper)
            throws Exception {
        String key = payload.get("authUserId").asText();
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", payload.get("eventId").asText());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "UserPreference");
        envelope.put("aggregateId", key);
        envelope.put("occurredAt", payload.get("occurredAt").asText());
        envelope.put("version", 1);
        envelope.putNull("traceId");
        envelope.set("payload", payload);
        return new ConsumerRecord<>(UserProfileKafkaConsumer.TOPIC, 0, 0L, key,
                objectMapper.writeValueAsString(envelope));
    }

    /** The fixture lives at the repository root; tests run from the service directory. */
    static Path sharedFixture() throws IOException {
        for (Path dir = Path.of("").toAbsolutePath(); dir != null; dir = dir.getParent()) {
            Path candidate = dir.resolve(FIXTURE);
            if (Files.isRegularFile(candidate)) {
                return candidate;
            }
        }
        throw new IOException("Shared event fixture not found: " + FIXTURE);
    }
}
