package com.parkio.parking.infrastructure.messaging;

import com.parkio.platform.messaging.EventEnvelope;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.ParkingApplicationService;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Applies authoritative moderator rejections to parking state. No parking event is
 * emitted, so this consumer cannot close the parking-to-moderation event loop.
 *
 * <p>A decision made in the spot review queue (#808) carries {@code fromReviewQueue = true}
 * and applies only to a spot still in {@code PENDING_REVIEW}; a decision on a case applies as
 * before. An event without the field is a decision on a case. Either decision is ignored when
 * its {@code moderatorUserId} submitted the spot.
 *
 * <p>{@code UserSuspended} ends the suspended owner's open spots (reason {@code OWNER_SUSPENDED});
 * {@code UserRestored} brings nothing back and is ignored.
 */
@Component
@ConditionalOnProperty(
        name = "parkio.kafka.moderation-consumer.enabled",
        havingValue = "true",
        matchIfMissing = true)
public class ModerationActionsKafkaConsumer {

    public static final String TOPIC = "parkio.moderation.action";
    public static final String GROUP = "parkio.parking";

    private static final String REJECTED_BY_MODERATOR = "ParkingSpotRejectedByModerator";
    private static final String APPROVED_BY_MODERATOR = "ParkingSpotApprovedByModerator";
    private static final String USER_SUSPENDED = "UserSuspended";
    private static final Logger log = LoggerFactory.getLogger(ModerationActionsKafkaConsumer.class);

    private final ParkingApplicationService parking;
    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public ModerationActionsKafkaConsumer(
            ParkingApplicationService parking,
            JdbcTemplate jdbc,
            ObjectMapper objectMapper,
            Clock clock) {
        this.parking = parking;
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @Transactional
    @KafkaListener(
            topics = TOPIC,
            groupId = GROUP,
            containerFactory = "parkingKafkaListenerContainerFactory")
    public void onMessage(
            ConsumerRecord<String, String> record,
            @Header(name = "eventType", required = false) String eventTypeHeader,
            @Header(name = "traceId", required = false) String traceIdHeader,
            Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();
        String traceId = traceIdHeader != null ? traceIdHeader : envelope.traceId();
        if (traceId != null) {
            MDC.put("correlationId", traceId);
        }
        try {
            if (REJECTED_BY_MODERATOR.equals(eventType)) {
                ModeratorDecision event =
                        objectMapper.treeToValue(envelope.payload(), ModeratorDecision.class);
                if (markProcessing(event.eventId(), eventType)) {
                    if (event.madeInReviewQueue()) {
                        parking.rejectSpotFromReviewQueue(
                                event.parkingSpotId(),
                                event.eventId(),
                                envelope.occurredAt(),
                                event.moderatorUserId());
                    } else {
                        parking.rejectSpotByModerator(
                                event.parkingSpotId(),
                                event.eventId(),
                                envelope.occurredAt(),
                                event.moderatorUserId(),
                                null);
                    }
                }
            } else if (APPROVED_BY_MODERATOR.equals(eventType)) {
                // The human exit from PENDING_REVIEW. Without it a spot the AI was unsure
                // about could never be published, whatever a moderator decided.
                ModeratorDecision event =
                        objectMapper.treeToValue(envelope.payload(), ModeratorDecision.class);
                if (markProcessing(event.eventId(), eventType)) {
                    if (event.madeInReviewQueue()) {
                        parking.approveSpotFromReviewQueue(
                                event.parkingSpotId(),
                                event.eventId(),
                                envelope.occurredAt(),
                                event.moderatorUserId());
                    } else {
                        parking.approveSpotByModerator(
                                event.parkingSpotId(),
                                event.eventId(),
                                envelope.occurredAt(),
                                event.moderatorUserId());
                    }
                }
            } else if (USER_SUSPENDED.equals(eventType)) {
                UserSuspended event = objectMapper.treeToValue(envelope.payload(), UserSuspended.class);
                if (event.eventId() != null && event.userId() != null && markProcessing(event.eventId(), eventType)) {
                    parking.endOpenSpotsOfSuspendedOwner(event.userId(), event.occurredAt());
                }
            } else {
                log.debug("Ignoring unsupported event type {} on {}", eventType, TOPIC);
            }
            AcknowledgeAfterCommit.acknowledge(ack);
        } finally {
            MDC.remove("correlationId");
        }
    }

    private boolean markProcessing(UUID eventId, String eventType) {
        return jdbc.update(
                """
                INSERT INTO inbox_events (id, event_type, processed_at)
                VALUES (?, ?, ?)
                ON CONFLICT (id) DO NOTHING
                """,
                eventId,
                eventType,
                Timestamp.from(clock.instant())) == 1;
    }

    /**
     * Shared shape of the moderator approve/reject payloads (both are spot-targeted).
     * {@code fromReviewQueue} is optional: events written before #808 do not carry it.
     */
    /** The fields of {@code UserSuspended} this service reads. */
    private record UserSuspended(UUID eventId, UUID userId, Instant occurredAt) {
    }

    private record ModeratorDecision(
            UUID eventId, UUID parkingSpotId, UUID moderatorUserId, Boolean fromReviewQueue) {

        boolean madeInReviewQueue() {
            return Boolean.TRUE.equals(fromReviewQueue);
        }
    }
}
