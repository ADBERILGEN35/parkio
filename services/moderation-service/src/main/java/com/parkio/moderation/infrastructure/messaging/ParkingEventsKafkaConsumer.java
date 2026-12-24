package com.parkio.moderation.infrastructure.messaging;

import com.parkio.platform.messaging.EventEnvelope;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.ParkingSpotCreatedHandler;
import com.parkio.moderation.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.moderation.application.event.ParkingSpotCreatedEvent;
import com.parkio.moderation.application.event.ParkingSpotEndedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.event.ParkingSpotVerifiedEvent;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.parking.spot} (group {@code parkio.moderation}) and opens a
 * moderation case for illegal/risky community signals. Idempotency is enforced by the inbox
 * inside the handler (dedupe by {@code eventId}); the offset is acknowledged only after
 * the handler's transaction commits.
 *
 * <p>{@code ParkingSpotVerified} is handled only when its result is
 * {@code ILLEGAL_OR_RISKY}. Legacy {@code ParkingSpotRejected} events remain supported.
 * {@code ParkingSpotReviewFailed} closes the spot's open case as {@code EXPIRED} (#814), and so does
 * {@code ParkingSpotRejectionApplied} when the automatic photo check refused the spot.
 * {@code ParkingSpotCreated} records the spot's owner, so the owner's account erasure can close the
 * spot's moderation (#841). {@code ParkingSpotExpired}, {@code ParkingSpotMarkedFilled} and
 * {@code ParkingSpotClaimed} record that a published spot ended, which staff see on its case; the case
 * stays open. The case of a spot its owner took back before it was published closes as {@code EXPIRED}.
 * {@code ParkingSpotClaimUndone} takes a recorded claim back. Other lifecycle events and unknown future
 * types are ignored and acked. On failure the record is retried and
 * ultimately dead-lettered by the container's error handler (reuses the service's
 * {@code moderationKafkaListenerContainerFactory} → {@code parkio.dlt.moderation}).
 */
@Component
public class ParkingEventsKafkaConsumer {

    public static final String PARKING_SPOT_TOPIC = "parkio.parking.spot";
    public static final String GROUP = "parkio.moderation";

    private static final String SPOT_REJECTED = "ParkingSpotRejected";
    private static final String SPOT_VERIFIED = "ParkingSpotVerified";
    private static final String SPOT_REVIEW_FAILED = "ParkingSpotReviewFailed";
    private static final String SPOT_REJECTION_APPLIED = "ParkingSpotRejectionApplied";
    private static final String SPOT_CREATED = "ParkingSpotCreated";
    private static final String SPOT_CLAIM_UNDONE = "ParkingSpotClaimUndone";

    private static final Logger log = LoggerFactory.getLogger(ParkingEventsKafkaConsumer.class);

    private final ModerationApplicationService moderationService;
    private final ParkingSpotCreatedHandler spotCreated;
    private final ObjectMapper objectMapper;

    public ParkingEventsKafkaConsumer(ModerationApplicationService moderationService,
                                      ParkingSpotCreatedHandler spotCreated,
                                      ObjectMapper objectMapper) {
        this.moderationService = moderationService;
        this.spotCreated = spotCreated;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = PARKING_SPOT_TOPIC,
            groupId = GROUP,
            containerFactory = "moderationKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();

        switch (eventType == null ? "" : eventType) {
            case SPOT_VERIFIED -> moderationService.handleParkingSpotVerified(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotVerifiedEvent.class));
            case SPOT_REJECTED -> moderationService.handleParkingSpotRejected(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotRejectedEvent.class));
            case SPOT_REVIEW_FAILED -> moderationService.handleParkingSpotReviewFailed(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotReviewFailedEvent.class));
            case SPOT_REJECTION_APPLIED -> moderationService.handleParkingSpotRejectionApplied(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotRejectionAppliedEvent.class));
            case SPOT_CREATED -> spotCreated.handle(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotCreatedEvent.class));
            case ModerationApplicationService.SPOT_EXPIRED, ModerationApplicationService.SPOT_MARKED_FILLED,
                 ModerationApplicationService.SPOT_CLAIMED -> moderationService.handleParkingSpotEnded(eventType,
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotEndedEvent.class));
            case SPOT_CLAIM_UNDONE -> moderationService.handleParkingSpotClaimUndone(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotClaimUndoneEvent.class));
            default -> log.debug("Ignoring unsupported event type {} on {}", eventType, PARKING_SPOT_TOPIC);
        }
        ack.acknowledge();
    }
}
