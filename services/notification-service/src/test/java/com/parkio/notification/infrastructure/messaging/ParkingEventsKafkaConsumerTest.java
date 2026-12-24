package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.ParkingSpotActivatedEvent;
import com.parkio.notification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.notification.application.event.ParkingSpotCreatedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectedEvent;
import com.parkio.notification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.notification.application.event.ParkingSpotReviewFailedEvent;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the parking→notification consumer: dispatch, ignore, ack. */
class ParkingEventsKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final NotificationApplicationService service = mock(NotificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ParkingEventsKafkaConsumer consumer = new ParkingEventsKafkaConsumer(service, objectMapper);

    @Test
    void dispatchesParkingSpotCreatedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        // Producer-only fields must be tolerated.
        payload.put("mediaId", UUID.randomUUID().toString());
        payload.put("status", "ACTIVE");
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotCreated", payload), "ParkingSpotCreated", ack);

        ArgumentCaptor<ParkingSpotCreatedEvent> captor = ArgumentCaptor.forClass(ParkingSpotCreatedEvent.class);
        verify(service).handleParkingSpotCreated(captor.capture());
        assertThat(captor.getValue().parkingSpotId()).isEqualTo(spotId);
        verify(ack).acknowledge();
    }

    /** parking-service's payload as it is written, with the fields this service does not read. */
    @Test
    void dispatchesParkingSpotActivatedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("mediaId", UUID.randomUUID().toString());
        payload.put("status", "ACTIVE");
        payload.put("occurredAt", "2026-12-10T09:15:41.123456Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotActivated", payload), null, ack);

        ArgumentCaptor<ParkingSpotActivatedEvent> captor = ArgumentCaptor.forClass(ParkingSpotActivatedEvent.class);
        verify(service).handleParkingSpotActivated(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ParkingSpotActivatedEvent(eventId, spotId, owner,
                java.time.Instant.parse("2026-12-10T09:15:41.123456Z")));
        verify(ack).acknowledge();
    }

    /** A handler that refuses the record leaves it unacknowledged for the container to retry and dead-letter. */
    @Test
    void aRefusedParkingSpotActivatedIsNotAcknowledged() {
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("parkingSpotId", spotId.toString());
        org.mockito.Mockito.doThrow(new IllegalArgumentException("ParkingSpotActivated needs ownerUserId"))
                .when(service).handleParkingSpotActivated(any());

        assertThatThrownBy(() -> consumer.onMessage(
                record(UUID.randomUUID(), spotId, "ParkingSpotActivated", payload), null, ack))
                .isInstanceOf(IllegalArgumentException.class);

        verify(ack, never()).acknowledge();
    }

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
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotRejected", payload), "ParkingSpotRejected", ack);

        ArgumentCaptor<ParkingSpotRejectedEvent> captor = ArgumentCaptor.forClass(ParkingSpotRejectedEvent.class);
        verify(service).handleParkingSpotRejected(captor.capture());
        assertThat(captor.getValue().parkingSpotId()).isEqualTo(spotId);
        verify(ack).acknowledge();
    }

    @Test
    void dispatchesParkingSpotReviewFailedAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("mediaId", UUID.randomUUID().toString());
        payload.put("previousStatus", "PENDING_REVIEW");
        payload.put("reason", "STALE_BEFORE_PUBLICATION");
        payload.put("attempts", 1);
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotReviewFailed", payload), "ParkingSpotReviewFailed", ack);

        ArgumentCaptor<ParkingSpotReviewFailedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotReviewFailedEvent.class);
        verify(service).handleParkingSpotReviewFailed(captor.capture());
        assertThat(captor.getValue().ownerUserId()).isEqualTo(owner);
        assertThat(captor.getValue().reason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        verify(ack).acknowledge();
    }

    /** The contract's own example, with the fraction digits the producer's clock may give. */
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "2026-12-09T10:00:00Z", "2026-12-09T10:00:00.123Z", "2026-12-09T10:00:00.123456Z",
            "2026-12-09T10:00:00.123456789Z"})
    void dispatchesParkingSpotRejectionAppliedAndAcks(String occurredAt) throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("source", "MODERATOR");
        payload.put("reasonCode", "MANUAL_MODERATOR_REJECTION");
        payload.put("occurredAt", occurredAt);
        // A field a later producer version may append; production reads with fail-on-unknown-properties off.
        payload.put("addedInALaterVersion", "ignored");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotRejectionApplied", payload), null, ack);

        ArgumentCaptor<ParkingSpotRejectionAppliedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotRejectionAppliedEvent.class);
        verify(service).handleParkingSpotRejectionApplied(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ParkingSpotRejectionAppliedEvent(eventId, spotId, owner,
                "MODERATOR", "MANUAL_MODERATOR_REJECTION", java.time.Instant.parse(occurredAt), null, null));
        verify(ack).acknowledge();
    }

    /** The fields parking-service added for C5 and C17 (#973) reach the handler. */
    @Test
    void readsTheRejectionsAppliedAfterEndAndWasPublishedFields() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("source", "MODERATOR");
        payload.put("reasonCode", "MANUAL_MODERATOR_REJECTION");
        payload.put("occurredAt", "2026-12-09T10:00:00Z");
        payload.put("appliedAfterEnd", true);
        payload.put("wasPublished", true);

        consumer.onMessage(record(eventId, spotId, "ParkingSpotRejectionApplied", payload), null, ack);

        ArgumentCaptor<ParkingSpotRejectionAppliedEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotRejectionAppliedEvent.class);
        verify(service).handleParkingSpotRejectionApplied(captor.capture());
        assertThat(captor.getValue().isAppliedAfterEnd()).isTrue();
        assertThat(captor.getValue().wasPublished()).isTrue();
        verify(ack).acknowledge();
    }

    /** The contract's payload of a claim taken back (#973). */
    @Test
    void dispatchesParkingSpotClaimUndoneAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("spotId", spotId.toString());
        payload.put("ownerUserId", owner.toString());
        payload.put("claimerUserId", claimer.toString());
        payload.put("claimedAt", "2026-12-09T09:58:00Z");
        payload.put("occurredAt", "2026-12-09T10:00:00Z");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotClaimUndone", payload), null, ack);

        ArgumentCaptor<ParkingSpotClaimUndoneEvent> captor = ArgumentCaptor.forClass(ParkingSpotClaimUndoneEvent.class);
        verify(service).handleParkingSpotClaimUndone(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ParkingSpotClaimUndoneEvent(eventId, spotId, owner, claimer,
                java.time.Instant.parse("2026-12-09T09:58:00Z"), java.time.Instant.parse("2026-12-09T10:00:00Z")));
        verify(ack).acknowledge();
    }

    /** An unreadable payload is thrown to the container, which retries it and dead-letters it, unacknowledged. */
    @Test
    void malformedParkingSpotRejectionAppliedIsNotAcknowledged() {
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", "not-a-uuid");
        payload.put("parkingSpotId", spotId.toString());

        assertThatThrownBy(() -> consumer.onMessage(
                record(UUID.randomUUID(), spotId, "ParkingSpotRejectionApplied", payload), null, ack))
                .isInstanceOf(Exception.class);

        verify(service, never()).handleParkingSpotRejectionApplied(any());
        verify(ack, never()).acknowledge();
    }

    /** Nobody is told that an owner took a spot back. */
    @Test
    void aSpotItsOwnerWithdrewIsNoNews() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("status", "EXPIRED");
        payload.put("occurredAt", "2026-12-24T09:00:00Z");
        payload.put("reason", "WITHDRAWN_BY_OWNER");

        consumer.onMessage(record(eventId, spotId, "ParkingSpotExpired", payload), "ParkingSpotExpired", ack);

        verifyNoInteractions(service);
        verify(ack).acknowledge();
    }

    @Test
    void ignoresUnsupportedEventTypeButStillAcks() throws Exception {
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(UUID.randomUUID(), spotId, "ParkingSpotVerified", payload),
                "ParkingSpotVerified", ack);

        verify(service, never()).handleParkingSpotCreated(any());
        verify(service, never()).handleParkingSpotActivated(any());
        verify(service, never()).handleParkingSpotRejected(any());
        verify(ack).acknowledge();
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
