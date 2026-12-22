package com.parkio.media.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.media.application.event.ParkingSpotCreatedEvent;
import com.parkio.media.application.event.ParkingSpotDeletedEvent;
import com.parkio.media.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.media.application.port.MediaAttachments;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.parking.spot} (group {@code parkio.media.spot}) to learn which spot uses a
 * photo: {@code ParkingSpotCreated} attaches the spot's photo, {@code ParkingSpotReviewFailed} of the
 * same spot releases it, and {@code ParkingSpotDeleted} hands it to the clean-up. Other and unknown event types, and events without a photo, are acknowledged
 * and ignored. Deduplicated by eventId through the inbox; the offset is acknowledged after the change
 * committed; failures are retried and then dead-lettered by the service's container factory
 * ({@code parkio.dlt.media}).
 *
 * <p>The mark only makes a delete refuse sooner: before deleting, the owner's delete and the clean-up
 * still ask parking-service, so a lagging or lost event never lets a used photo be deleted.
 */
@Component
public class ParkingSpotEventsKafkaConsumer {

    public static final String TOPIC = "parkio.parking.spot";
    public static final String GROUP = "parkio.media.spot";

    private static final Logger log = LoggerFactory.getLogger(ParkingSpotEventsKafkaConsumer.class);

    private final MediaAttachments attachments;
    private final ObjectMapper objectMapper;

    public ParkingSpotEventsKafkaConsumer(MediaAttachments attachments, ObjectMapper objectMapper) {
        this.attachments = attachments;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = TOPIC,
            groupId = GROUP,
            containerFactory = "mediaKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();
        if (ParkingSpotCreatedEvent.TYPE.equals(eventType)) {
            ParkingSpotCreatedEvent created =
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotCreatedEvent.class);
            if (complete(created.eventId(), created.parkingSpotId(), created.mediaId(), created.occurredAt())) {
                attachments.attach(created.eventId(), created.mediaId(), created.parkingSpotId(),
                        created.occurredAt());
            }
        } else if (ParkingSpotReviewFailedEvent.TYPE.equals(eventType)) {
            ParkingSpotReviewFailedEvent failed =
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotReviewFailedEvent.class);
            if (complete(failed.eventId(), failed.parkingSpotId(), failed.mediaId(), failed.occurredAt())) {
                attachments.release(failed.eventId(), failed.mediaId(), failed.parkingSpotId(),
                        failed.occurredAt());
            }
        } else if (ParkingSpotDeletedEvent.TYPE.equals(eventType)) {
            ParkingSpotDeletedEvent deleted =
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotDeletedEvent.class);
            if (complete(deleted.eventId(), deleted.parkingSpotId(), deleted.mediaId(), deleted.occurredAt())) {
                attachments.spotDeleted(deleted.eventId(), deleted.mediaId(), deleted.parkingSpotId(),
                        deleted.occurredAt());
            }
        } else {
            log.debug("Ignoring event type {} on {}", eventType, TOPIC);
        }
        ack.acknowledge();
    }

    /** A spot without a photo (an erased owner's re-emitted end) has nothing to record. */
    private static boolean complete(Object... fields) {
        for (Object field : fields) {
            if (field == null) {
                return false;
            }
        }
        return true;
    }
}
