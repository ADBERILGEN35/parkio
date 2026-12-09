package com.parkio.analytics.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.analytics.application.AnalyticsApplicationService;
import com.parkio.analytics.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.moderation.action} (group {@code parkio.analytics}) and counts a
 * moderator's spot rejection as {@code PARKING_REJECTED}; parking-service no longer publishes a
 * rejection of its own. Other types ({@code UserSuspended}, {@code UserRestored},
 * {@code ParkingSpotApprovedByModerator}, unknown future types) are ignored and acked.
 * Idempotency is the handler's inbox; failures are retried and dead-lettered by the shared
 * container factory ({@code parkio.dlt.analytics}).
 */
@Component
public class ModerationActionsKafkaConsumer {

    public static final String MODERATION_ACTION_TOPIC = "parkio.moderation.action";
    public static final String GROUP = "parkio.analytics";

    private static final String SPOT_REJECTED_BY_MODERATOR = "ParkingSpotRejectedByModerator";

    private static final Logger log = LoggerFactory.getLogger(ModerationActionsKafkaConsumer.class);

    private final AnalyticsApplicationService analyticsService;
    private final ObjectMapper objectMapper;

    public ModerationActionsKafkaConsumer(AnalyticsApplicationService analyticsService,
                                          ObjectMapper objectMapper) {
        this.analyticsService = analyticsService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = MODERATION_ACTION_TOPIC,
            groupId = GROUP,
            containerFactory = "gamificationScoreKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();

        if (SPOT_REJECTED_BY_MODERATOR.equals(eventType)) {
            analyticsService.handleParkingSpotRejectedByModerator(
                    objectMapper.treeToValue(envelope.payload(), ParkingSpotRejectedByModeratorEvent.class));
        } else {
            log.debug("Ignoring unsupported event type {} on {}", eventType, MODERATION_ACTION_TOPIC);
        }
        ack.acknowledge();
    }
}
