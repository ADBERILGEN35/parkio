package com.parkio.moderation.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.event.AccountSuspendedEvent;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.moderation.action} (group {@code parkio.moderation}) for the one event another
 * service produces there that moderation must know: an admin-panel {@code UserSuspended} from
 * auth-service ({@code origin = ADMIN_PANEL}), recorded as a decided case about the account.
 * This service publishes to the same topic; its own events (its {@code UserSuspended} carries no
 * origin, and every other type) are acked and ignored, so nothing loops. Idempotency is the inbox
 * plus the case id inside the handler; the offset is acknowledged after the handler's transaction
 * commits. On failure the record is retried and dead-lettered by the shared
 * {@code moderationKafkaListenerContainerFactory} ({@code parkio.dlt.moderation}).
 */
@Component
public class ModerationActionsKafkaConsumer {

    public static final String MODERATION_ACTION_TOPIC = "parkio.moderation.action";
    public static final String GROUP = "parkio.moderation";

    private static final Logger log = LoggerFactory.getLogger(ModerationActionsKafkaConsumer.class);

    private final ModerationApplicationService moderationService;
    private final ObjectMapper objectMapper;

    public ModerationActionsKafkaConsumer(ModerationApplicationService moderationService, ObjectMapper objectMapper) {
        this.moderationService = moderationService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = MODERATION_ACTION_TOPIC,
            groupId = GROUP,
            containerFactory = "moderationKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();
        if (AccountSuspendedEvent.TYPE.equals(eventType)) {
            AccountSuspendedEvent event = objectMapper.treeToValue(envelope.payload(), AccountSuspendedEvent.class);
            if (event.fromAdminPanel()) {
                moderationService.handleAccountSuspended(event);
            }
        } else {
            log.debug("Ignoring event type {} on {}", eventType, MODERATION_ACTION_TOPIC);
        }
        ack.acknowledge();
    }
}
