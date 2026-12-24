package com.parkio.media.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.media.application.port.MediaAttachments;
import com.parkio.platform.messaging.EventEnvelope;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;

/** parking-service's spot events, as they are published (extra fields included), mark which spot uses a photo. */
class ParkingSpotEventsKafkaConsumerTest {

    private static final Instant AT = Instant.parse("2026-12-10T09:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule())
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
    private final MediaAttachments attachments = mock(MediaAttachments.class);
    private final ParkingSpotEventsKafkaConsumer consumer = new ParkingSpotEventsKafkaConsumer(attachments, objectMapper);

    @Test
    void aCreatedSpotAttachesItsPhoto() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        AtomicBoolean acked = new AtomicBoolean();

        consumer.onMessage(record(eventId, "ParkingSpotCreated", spot, media), null, () -> acked.set(true));

        verify(attachments).attach(eventId, media, spot, AT);
        assertThat(acked).isTrue();
    }

    @Test
    void aSpotThatFailedReviewReleasesItsPhoto() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();

        consumer.onMessage(record(eventId, "ParkingSpotReviewFailed", spot, media), "ParkingSpotReviewFailed",
                () -> { });

        verify(attachments).release(eventId, media, spot, AT);
    }

    @Test
    void aDeletedSpotHandsItsPhotoToTheCleanUp() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        UUID media = UUID.randomUUID();
        AtomicBoolean acked = new AtomicBoolean();

        consumer.onMessage(record(eventId, "ParkingSpotDeleted", spot, media), null, () -> acked.set(true));

        verify(attachments).spotDeleted(eventId, media, spot, AT);
        assertThat(acked).isTrue();
    }

    @Test
    void otherEventsAndEventsWithoutAPhotoAreAcknowledgedAndIgnored() throws Exception {
        AtomicBoolean acked = new AtomicBoolean();

        consumer.onMessage(record(UUID.randomUUID(), "ParkingSpotDeleted", UUID.randomUUID(), null), null, () -> { });
        consumer.onMessage(record(UUID.randomUUID(), "ParkingSpotExpired", UUID.randomUUID(), UUID.randomUUID()),
                null, () -> { });
        consumer.onMessage(record(UUID.randomUUID(), "ParkingSpotReviewFailed", UUID.randomUUID(), null),
                null, () -> acked.set(true));

        verifyNoInteractions(attachments);
        assertThat(acked).isTrue();
    }

    /** The photo of a spot its owner withdrew stays: the owner and moderators still open it. */
    @Test
    void aSpotItsOwnerWithdrewKeepsItsPhoto() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        AtomicBoolean acked = new AtomicBoolean();
        EventEnvelope envelope = new EventEnvelope(eventId, "ParkingSpotExpired", "ParkingSpot", spot, AT, 1, null,
                objectMapper.valueToTree(Map.of("eventId", eventId, "parkingSpotId", spot,
                        "ownerUserId", UUID.randomUUID(), "status", "EXPIRED", "occurredAt", AT.toString(),
                        "reason", "WITHDRAWN_BY_OWNER")));

        consumer.onMessage(new ConsumerRecord<>(ParkingSpotEventsKafkaConsumer.TOPIC, 0, 0L, spot.toString(),
                objectMapper.writeValueAsString(envelope)), null, () -> acked.set(true));

        verifyNoInteractions(attachments);
        assertThat(acked).isTrue();
    }

    private ConsumerRecord<String, String> record(UUID eventId, String type, UUID spot, UUID media) throws Exception {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spot.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("mediaId", media == null ? null : media.toString());
        payload.put("latitude", 41.0);
        payload.put("longitude", 29.0);
        payload.put("status", "PENDING_VALIDATION");
        payload.put("occurredAt", AT.toString());
        EventEnvelope envelope = new EventEnvelope(eventId, type, "ParkingSpot", spot, AT, 1, null,
                objectMapper.valueToTree(payload));
        return new ConsumerRecord<>(ParkingSpotEventsKafkaConsumer.TOPIC, 0, 0L, spot.toString(),
                objectMapper.writeValueAsString(envelope));
    }
}
