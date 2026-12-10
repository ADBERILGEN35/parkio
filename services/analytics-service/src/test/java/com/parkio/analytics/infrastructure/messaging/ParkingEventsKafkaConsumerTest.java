package com.parkio.analytics.infrastructure.messaging;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.analytics.application.AnalyticsApplicationService;
import com.parkio.analytics.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.analytics.application.event.ParkingSpotRejectionAppliedEvent;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the parking→analytics consumer: dispatch, ignore, ack. */
class ParkingEventsKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final AnalyticsApplicationService service = mock(AnalyticsApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ParkingEventsKafkaConsumer consumer = new ParkingEventsKafkaConsumer(service, objectMapper);

    @Test
    void dispatchesAllProjectedTypesAndAcks() throws Exception {
        consumer.onMessage(record("ParkingSpotCreated"), "ParkingSpotCreated", ack);
        consumer.onMessage(record("ParkingSpotVerified"), "ParkingSpotVerified", ack);
        consumer.onMessage(record("ParkingSpotClaimed"), "ParkingSpotClaimed", ack);
        consumer.onMessage(record("ParkingSpotRejected"), "ParkingSpotRejected", ack);
        consumer.onMessage(record("ParkingSpotRejectionApplied"), "ParkingSpotRejectionApplied", ack);
        consumer.onMessage(record("ParkingSpotClaimUndone"), "ParkingSpotClaimUndone", ack);

        verify(service).handleParkingSpotClaimUndone(any());
        verify(service).handleParkingSpotCreated(any());
        verify(service).handleParkingSpotVerified(any());
        verify(service).handleParkingSpotClaimed(any());
        verify(service).handleParkingSpotRejected(any());
        verify(service).handleParkingSpotRejectionApplied(any());
        verify(ack, org.mockito.Mockito.times(6)).acknowledge();
    }

    @Test
    void readsAClaimUndoneWithItsClaimTime() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("spotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("claimerUserId", claimer.toString());
        payload.put("claimedAt", "2026-06-07T23:58:00Z");
        payload.put("occurredAt", "2026-06-08T00:01:00Z");
        payload.put("someFutureField", true);

        consumer.onMessage(record("ParkingSpotClaimUndone", eventId, spotId, payload), "ParkingSpotClaimUndone", ack);

        org.mockito.ArgumentCaptor<ParkingSpotClaimUndoneEvent> captor =
                org.mockito.ArgumentCaptor.forClass(ParkingSpotClaimUndoneEvent.class);
        verify(service).handleParkingSpotClaimUndone(captor.capture());
        org.assertj.core.api.Assertions.assertThat(captor.getValue()).isEqualTo(new ParkingSpotClaimUndoneEvent(
                eventId, spotId, captor.getValue().ownerUserId(), claimer,
                java.time.Instant.parse("2026-06-07T23:58:00Z"), java.time.Instant.parse("2026-06-08T00:01:00Z")));
        verify(ack).acknowledge();
    }

    @Test
    void anAppliedRejectionWithTheNewOptionalFieldsIsReadAsBefore() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        for (boolean appliedAfterEnd : new boolean[] {true, false}) {
            ObjectNode payload = objectMapper.createObjectNode();
            payload.put("eventId", eventId.toString());
            payload.put("parkingSpotId", spotId.toString());
            payload.put("ownerUserId", UUID.randomUUID().toString());
            payload.put("source", "MODERATOR");
            payload.put("reasonCode", "MANUAL_MODERATOR_REJECTION");
            payload.put("appliedAfterEnd", appliedAfterEnd);
            payload.put("wasPublished", !appliedAfterEnd);
            payload.put("occurredAt", "2026-06-08T12:00:00Z");
            consumer.onMessage(record("ParkingSpotRejectionApplied", eventId, spotId, payload),
                    "ParkingSpotRejectionApplied", ack);
        }

        org.mockito.ArgumentCaptor<ParkingSpotRejectionAppliedEvent> captor =
                org.mockito.ArgumentCaptor.forClass(ParkingSpotRejectionAppliedEvent.class);
        verify(service, org.mockito.Mockito.times(2)).handleParkingSpotRejectionApplied(captor.capture());
        org.assertj.core.api.Assertions.assertThat(captor.getAllValues()).allSatisfy(event -> {
            org.assertj.core.api.Assertions.assertThat(event.eventId()).isEqualTo(eventId);
            org.assertj.core.api.Assertions.assertThat(event.parkingSpotId()).isEqualTo(spotId);
            org.assertj.core.api.Assertions.assertThat(event.source()).isEqualTo("MODERATOR");
        });
    }

    @Test
    void ignoresUnsupportedEventTypeButStillAcks() throws Exception {
        consumer.onMessage(record("ParkingSpotMarkedFilled"), "ParkingSpotMarkedFilled", ack);

        verify(service, never()).handleParkingSpotCreated(any());
        verify(service, never()).handleParkingSpotVerified(any());
        verify(service, never()).handleParkingSpotClaimed(any());
        verify(service, never()).handleParkingSpotRejected(any());
        verify(ack).acknowledge();
    }

    private ConsumerRecord<String, String> record(String eventType, UUID eventId, UUID spotId, ObjectNode payload)
            throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", spotId.toString());
        envelope.put("occurredAt", "2026-06-08T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.parking.spot", 0, 0L,
                spotId.toString(), objectMapper.writeValueAsString(envelope));
    }

    private ConsumerRecord<String, String> record(String eventType) throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("actorUserId", UUID.randomUUID().toString());
        payload.put("result", "AVAILABLE");
        // Producer-only fields must be tolerated.
        payload.put("verificationCount", 2);
        payload.put("status", "VERIFIED");
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", spotId.toString());
        envelope.put("occurredAt", "2026-06-08T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.parking.spot", 0, 0L,
                spotId.toString(), objectMapper.writeValueAsString(envelope));
    }
}
