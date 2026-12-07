package com.parkio.notification.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.NotificationsSwitchChangedEvent;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.user.profile} (group {@code parkio.notification}) for the user's
 * notifications switch, {@code NotificationsSwitchChanged} (#666). user-service keys the records by
 * the authUserId, so one user's changes arrive in order. Idempotency is the inbox inside the handler
 * (dedupe by {@code eventId}); the offset is acknowledged only after the handler's transaction
 * commits.
 *
 * <p>Other types on the topic ({@code UserProfileCreated}) and unknown future types are ignored and
 * acked. On failure the record is retried and then dead-lettered by the container's error handler
 * (see {@link NotificationKafkaConsumerConfig}).
 */
@Component
public class UserProfileKafkaConsumer {

    public static final String TOPIC = "parkio.user.profile";
    public static final String GROUP = "parkio.notification";

    private static final Logger log = LoggerFactory.getLogger(UserProfileKafkaConsumer.class);

    private final NotificationApplicationService notificationService;
    private final ObjectMapper objectMapper;

    public UserProfileKafkaConsumer(NotificationApplicationService notificationService, ObjectMapper objectMapper) {
        this.notificationService = notificationService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = TOPIC,
            groupId = GROUP,
            containerFactory = "gamificationScoreKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();
        if (NotificationsSwitchChangedEvent.TYPE.equals(eventType)) {
            notificationService.handleNotificationsSwitchChanged(
                    objectMapper.treeToValue(envelope.payload(), NotificationsSwitchChangedEvent.class));
        } else {
            log.debug("Ignoring event type {} on {}", eventType, TOPIC);
        }
        ack.acknowledge();
    }
}
