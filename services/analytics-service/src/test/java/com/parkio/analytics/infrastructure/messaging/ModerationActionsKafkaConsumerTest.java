package com.parkio.analytics.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.analytics.application.AnalyticsApplicationService;
import com.parkio.analytics.application.event.ParkingSpotRejectedByModeratorEvent;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the moderation-action → analytics consumer: dispatch, ignore, ack. */
class ModerationActionsKafkaConsumerTest {

    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final AnalyticsApplicationService service = mock(AnalyticsApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ModerationActionsKafkaConsumer consumer = new ModerationActionsKafkaConsumer(service, objectMapper);

    @Test
    void dispatchesModeratorRejectionAndAcks() throws Exception {
        UUID spotId = UUID.randomUUID();

        consumer.onMessage(record("ParkingSpotRejectedByModerator", spotId), "ParkingSpotRejectedByModerator", ack);

        ArgumentCaptor<ParkingSpotRejectedByModeratorEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotRejectedByModeratorEvent.class);
        verify(service).handleParkingSpotRejectedByModerator(captor.capture());
        assertThat(captor.getValue().parkingSpotId()).isEqualTo(spotId);
        assertThat(captor.getValue().ownerUserId()).isNull();
        verify(ack).acknowledge();
    }

    @Test
    void ignoresOtherModerationActionsButStillAcks() throws Exception {
        consumer.onMessage(record("UserSuspended", UUID.randomUUID()), "UserSuspended", ack);
        consumer.onMessage(record("ParkingSpotApprovedByModerator", UUID.randomUUID()), null, ack);

        verify(service, never()).handleParkingSpotRejectedByModerator(any());
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    private ConsumerRecord<String, String> record(String eventType, UUID spotId) throws Exception {
        UUID eventId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.putNull("ownerUserId");
        payload.put("moderatorUserId", UUID.randomUUID().toString());
        payload.put("moderationCaseId", UUID.randomUUID().toString());
        payload.put("reason", "FAKE_PHOTO");
        payload.put("fromReviewQueue", false);
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", spotId.toString());
        envelope.put("occurredAt", "2026-06-08T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.moderation.action", 0, 0L,
                spotId.toString(), objectMapper.writeValueAsString(envelope));
    }
}
