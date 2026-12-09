package com.parkio.auth.infrastructure.messaging;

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
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.event.PreferredLocaleChangedEvent;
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
 * The parkio.user.profile consumer reads user-service's payload as the shared fixture
 * {@code docs/architecture/event-fixtures/PreferredLocaleChanged.json} has it (the producer's contract test
 * checks the same file) and ignores the topic's other types.
 */
class UserProfileKafkaConsumerTest {

    static final String FIXTURE = "docs/architecture/event-fixtures/PreferredLocaleChanged.json";

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final AuthApplicationService service = mock(AuthApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final UserProfileKafkaConsumer consumer = new UserProfileKafkaConsumer(service, objectMapper);

    @Test
    void thePreferredLocaleChangedFixtureIsHandedOnAsSent() throws Exception {
        JsonNode payload = objectMapper.readTree(Files.readString(sharedFixture()));

        consumer.onMessage(record("PreferredLocaleChanged", payload), "PreferredLocaleChanged", ack);

        ArgumentCaptor<PreferredLocaleChangedEvent> event = ArgumentCaptor.forClass(PreferredLocaleChangedEvent.class);
        verify(service).handlePreferredLocaleChanged(event.capture());
        assertThat(event.getValue().eventId()).isEqualTo(UUID.fromString(payload.get("eventId").asText()));
        assertThat(event.getValue().authUserId()).isEqualTo(UUID.fromString(payload.get("authUserId").asText()));
        assertThat(event.getValue().preferredLocale()).isEqualTo(payload.get("preferredLocale").asText());
        assertThat(event.getValue().occurredAt()).isEqualTo(Instant.parse(payload.get("occurredAt").asText()));
        verify(ack).acknowledge();
    }

    @Test
    void theEnvelopeTypeIsUsedWhenTheHeaderIsMissing() throws Exception {
        consumer.onMessage(record("PreferredLocaleChanged", objectMapper.readTree(Files.readString(sharedFixture()))),
                null, ack);

        verify(service).handlePreferredLocaleChanged(any());
        verify(ack).acknowledge();
    }

    @Test
    void theTopicsOtherTypesAreIgnoredAndAcked() throws Exception {
        ObjectNode other = objectMapper.createObjectNode();
        other.put("eventId", UUID.randomUUID().toString());
        other.put("authUserId", UUID.randomUUID().toString());
        other.put("notificationsEnabled", false);

        consumer.onMessage(record("NotificationsSwitchChanged", other), "NotificationsSwitchChanged", ack);
        consumer.onMessage(record("SomeFutureProfileEvent", other), "SomeFutureProfileEvent", ack);

        verify(service, never()).handlePreferredLocaleChanged(any());
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    private ConsumerRecord<String, String> record(String eventType, JsonNode payload) throws Exception {
        String key = payload.path("authUserId").asText(UUID.randomUUID().toString());
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", UUID.randomUUID().toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "UserPreference");
        envelope.put("aggregateId", key);
        envelope.put("occurredAt", "2026-12-09T09:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>(UserProfileKafkaConsumer.USER_PROFILE_TOPIC, 0, 0L, key,
                objectMapper.writeValueAsString(envelope));
    }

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
