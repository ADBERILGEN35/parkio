package com.parkio.moderation.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.ParkingSpotCreatedHandler;
import com.parkio.moderation.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.event.ParkingSpotEndedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.event.ParkingSpotVerifiedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the parking→moderation consumer: dispatch, ignore, ack. */
class ParkingEventsKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final ModerationApplicationService service = mock(ModerationApplicationService.class);
    private final ParkingSpotCreatedHandler spotCreated = mock(ParkingSpotCreatedHandler.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ParkingEventsKafkaConsumer consumer =
            new ParkingEventsKafkaConsumer(service, spotCreated, objectMapper);

    @Test
    void dispatchesParkingSpotRejectedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("actorUserId", UUID.randomUUID().toString());
        payload.put("result", "ILLEGAL_OR_RISKY");
        // Producer-only field must be tolerated.
        payload.put("status", "REJECTED");
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotRejected", payload), "ParkingSpotRejected", ack);

        ArgumentCaptor<ParkingSpotRejectedEvent> captor = ArgumentCaptor.forClass(ParkingSpotRejectedEvent.class);
        verify(service).handleParkingSpotRejected(captor.capture());
        assertThat(captor.getValue().parkingSpotId()).isEqualTo(spotId);
        verify(ack).acknowledge();
    }

    @Test
    void dispatchesIllegalRiskParkingSpotVerifiedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("actorUserId", UUID.randomUUID().toString());
        payload.put("result", "ILLEGAL_OR_RISKY");
        payload.put("verificationCount", 0);
        payload.put("status", "SUSPICIOUS");
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotVerified", payload),
                "ParkingSpotVerified", ack);

        ArgumentCaptor<ParkingSpotVerifiedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotVerifiedEvent.class);
        verify(service).handleParkingSpotVerified(captor.capture());
        assertThat(captor.getValue().isIllegalOrRisky()).isTrue();
        verify(ack).acknowledge();
    }

    /** #814: a spot whose review ended in parking-service closes its case as EXPIRED. */
    @Test
    void dispatchesParkingSpotReviewFailedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        // Producer fields moderation does not use must be tolerated.
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("mediaId", mediaId.toString());
        payload.put("previousStatus", "PENDING_REVIEW");
        payload.put("reason", "STALE_BEFORE_PUBLICATION");
        payload.put("attempts", 2);
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotReviewFailed", payload),
                "ParkingSpotReviewFailed", ack);

        ArgumentCaptor<ParkingSpotReviewFailedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotReviewFailedEvent.class);
        verify(service).handleParkingSpotReviewFailed(captor.capture());
        assertThat(captor.getValue().eventId()).isEqualTo(eventId);
        assertThat(captor.getValue().parkingSpotId()).isEqualTo(spotId);
        assertThat(captor.getValue().mediaId()).isEqualTo(mediaId);
        assertThat(captor.getValue().reason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        verify(ack).acknowledge();
    }

    /** The automatic refusal of a spot, with every field parking-service sends. */
    @Test
    void dispatchesParkingSpotRejectionAppliedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("source", "AI");
        payload.put("occurredAt", "2026-12-22T12:00:00Z");
        // Producer fields moderation does not use must be tolerated.
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("reasonCode", "INDOOR_SCENE");
        payload.put("appliedAfterEnd", false);
        payload.put("wasPublished", false);

        consumer.onMessage(record(eventId, spotId, "ParkingSpotRejectionApplied", payload),
                "ParkingSpotRejectionApplied", ack);

        verify(service).handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(eventId, spotId, "AI",
                Instant.parse("2026-12-22T12:00:00Z")));
        verify(ack).acknowledge();
    }

    /**
     * #841: parking-service's one-off re-emission for a spot the erasure sentinel owns. The payload
     * has no {@code mediaId} (the erasure cleared the photo), the owner field is the sentinel and the
     * spot may have been published; it still reaches the handler with the spot's recorded end.
     */
    @Test
    void dispatchesAnOwnerErasedReviewFailureWithoutAPhotoAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", "00000000-0000-4000-8000-000000000001");
        payload.put("previousStatus", "ACTIVE");
        payload.put("reason", "OWNER_ERASED");
        payload.put("attempts", 0);
        payload.put("occurredAt", "2026-03-05T11:20:00.000001Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotReviewFailed", payload),
                "ParkingSpotReviewFailed", ack);

        ArgumentCaptor<ParkingSpotReviewFailedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotReviewFailedEvent.class);
        verify(service).handleParkingSpotReviewFailed(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ParkingSpotReviewFailedEvent(eventId, spotId, null, "ACTIVE",
                "OWNER_ERASED", Instant.parse("2026-03-05T11:20:00.000001Z")));
        verify(ack).acknowledge();
    }

    /** #841: the spot's owner, so the owner's erasure can find the spot. */
    @Test
    void dispatchesParkingSpotCreatedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", ownerId.toString());
        // Producer fields moderation does not use must be tolerated.
        payload.put("mediaId", UUID.randomUUID().toString());
        payload.put("latitude", 41.0082);
        payload.put("longitude", 28.9784);
        payload.put("status", "PENDING_REVIEW");
        payload.put("occurredAt", "2026-06-08T12:00:00.123456Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotCreated", payload), "ParkingSpotCreated", ack);

        ArgumentCaptor<ParkingSpotCreatedEvent> captor = ArgumentCaptor.forClass(ParkingSpotCreatedEvent.class);
        verify(spotCreated).handle(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ParkingSpotCreatedEvent(eventId, spotId, ownerId,
                Instant.parse("2026-06-08T12:00:00.123456Z")));
        verify(ack).acknowledge();
    }

    @Test
    void ignoresUnsupportedEventTypeButStillAcks() throws Exception {
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(UUID.randomUUID(), spotId, "ParkingSpotActivated", payload),
                "ParkingSpotActivated", ack);

        verify(service, never()).handleParkingSpotEnded(any(), any());
        verify(service, never()).handleParkingSpotRejected(any());
        verify(service, never()).handleParkingSpotVerified(any());
        verify(service, never()).handleParkingSpotReviewFailed(any());
        verify(spotCreated, never()).handle(any());
        verify(ack).acknowledge();
    }

    /** A spot its owner withdrew ends like any other one, with its own reason and what it was before. */
    @Test
    void readsTheReasonOfASpotItsOwnerWithdrew() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("status", "EXPIRED");
        payload.put("previousStatus", "PENDING_REVIEW");
        payload.put("occurredAt", "2026-12-24T09:00:00Z");
        payload.put("reason", "WITHDRAWN_BY_OWNER");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotExpired", payload), "ParkingSpotExpired", ack);

        verify(service).handleParkingSpotEnded("ParkingSpotExpired", new ParkingSpotEndedEvent(
                eventId, spotId, "PENDING_REVIEW", "WITHDRAWN_BY_OWNER", Instant.parse("2026-12-24T09:00:00Z")));
        verify(service, never()).handleParkingSpotReviewFailed(any());
        verify(ack).acknowledge();
    }

    /** A published spot's end is recorded (its case stays open); an undone claim is taken back. */
    @Test
    void dispatchesTheEndsOfASpotAndAnUndoneClaimAndAcks() throws Exception {
        UUID spotId = UUID.randomUUID();
        for (String type : java.util.List.of("ParkingSpotExpired", "ParkingSpotMarkedFilled", "ParkingSpotClaimed")) {
            UUID eventId = UUID.randomUUID();
            ObjectNode payload = objectMapper.createObjectNode();
            payload.put("eventId", eventId.toString());
            payload.put("parkingSpotId", spotId.toString());
            payload.put("ownerUserId", UUID.randomUUID().toString());
            payload.put("status", "EXPIRED");
            payload.put("occurredAt", "2026-06-08T12:00:00Z");
            if (type.equals("ParkingSpotExpired")) {
                payload.put("reason", "OWNER_SUSPENDED");
            }
            consumer.onMessage(record(eventId, spotId, type, payload), type, ack);

            ArgumentCaptor<ParkingSpotEndedEvent> captor = ArgumentCaptor.forClass(ParkingSpotEndedEvent.class);
            verify(service).handleParkingSpotEnded(org.mockito.ArgumentMatchers.eq(type), captor.capture());
            assertThat(captor.getValue()).isEqualTo(new ParkingSpotEndedEvent(eventId, spotId, null,
                    type.equals("ParkingSpotExpired") ? "OWNER_SUSPENDED" : null,
                    Instant.parse("2026-06-08T12:00:00Z")));
        }
        UUID undoId = UUID.randomUUID();
        ObjectNode undo = objectMapper.createObjectNode();
        undo.put("eventId", undoId.toString());
        undo.put("spotId", spotId.toString());
        undo.put("claimerUserId", UUID.randomUUID().toString());
        undo.put("occurredAt", "2026-06-08T12:01:00Z");
        consumer.onMessage(record(undoId, spotId, "ParkingSpotClaimUndone", undo), "ParkingSpotClaimUndone", ack);

        verify(service).handleParkingSpotClaimUndone(new ParkingSpotClaimUndoneEvent(undoId, spotId,
                Instant.parse("2026-06-08T12:01:00Z")));
        verify(ack, org.mockito.Mockito.times(4)).acknowledge();
    }

    private ConsumerRecord<String, String> record(UUID eventId, UUID spotId, String eventType, ObjectNode payload)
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
}
