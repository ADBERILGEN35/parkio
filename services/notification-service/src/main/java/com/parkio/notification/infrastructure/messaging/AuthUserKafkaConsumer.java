package com.parkio.notification.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.UserSessionsRevokedEvent;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.auth.user} (group {@code parkio.notification}) for {@code UserSessionsRevoked} (C23):
 * ended sessions stop the pushes of the devices they ran on. auth-service keys the records by the user, so one
 * user's events arrive in order. Idempotency is the inbox inside the handler (dedupe by {@code eventId}); the
 * offset is acknowledged only after the handler's transaction commits.
 *
 * <p>Other types on the topic ({@code UserRegistered}) and unknown future types are ignored and acked. On failure
 * the record is retried and then dead-lettered by the container's error handler (see
 * {@link NotificationKafkaConsumerConfig}).
 */
@Component
public class AuthUserKafkaConsumer {

    public static final String TOPIC = "parkio.auth.user";
    public static final String GROUP = "parkio.notification";

    private static final Logger log = LoggerFactory.getLogger(AuthUserKafkaConsumer.class);

    private final NotificationApplicationService notificationService;
    private final ObjectMapper objectMapper;

    public AuthUserKafkaConsumer(NotificationApplicationService notificationService, ObjectMapper objectMapper) {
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
        if (UserSessionsRevokedEvent.TYPE.equals(eventType)) {
            notificationService.handleUserSessionsRevoked(
                    objectMapper.treeToValue(envelope.payload(), UserSessionsRevokedEvent.class));
        } else {
            log.debug("Ignoring event type {} on {}", eventType, TOPIC);
        }
        ack.acknowledge();
    }
}
