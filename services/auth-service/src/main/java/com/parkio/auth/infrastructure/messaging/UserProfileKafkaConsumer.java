package com.parkio.auth.infrastructure.messaging;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.event.PreferredLocaleChangedEvent;
import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import com.parkio.platform.messaging.EventEnvelope;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

/**
 * Consumes {@code parkio.user.profile} (group {@code parkio.auth}) so that the language of auth-service's
 * e-mails ({@code auth_users.preferred_locale}) follows the language the user picks in the app. Only
 * {@code PreferredLocaleChanged} is handled; the topic's other types are ignored and acked. Deduplicated
 * through the inbox and ordered by {@code occurredAt} in the handler; failures are retried and then
 * dead-lettered by {@code authKafkaListenerContainerFactory}.
 */
@Component
@Profile("!" + RecoveryReplayLaunch.PROFILE)
public class UserProfileKafkaConsumer {

    public static final String USER_PROFILE_TOPIC = "parkio.user.profile";

    private static final Logger log = LoggerFactory.getLogger(UserProfileKafkaConsumer.class);

    private final AuthApplicationService authService;
    private final ObjectMapper objectMapper;

    public UserProfileKafkaConsumer(AuthApplicationService authService, ObjectMapper objectMapper) {
        this.authService = authService;
        this.objectMapper = objectMapper;
    }

    @KafkaListener(
            topics = USER_PROFILE_TOPIC,
            groupId = ModerationActionsKafkaConsumer.GROUP,
            containerFactory = "authKafkaListenerContainerFactory")
    public void onMessage(ConsumerRecord<String, String> record,
                          @Header(name = "eventType", required = false) String eventTypeHeader,
                          Acknowledgment ack) throws Exception {
        EventEnvelope envelope = objectMapper.readValue(record.value(), EventEnvelope.class);
        String eventType = eventTypeHeader != null ? eventTypeHeader : envelope.eventType();
        if (PreferredLocaleChangedEvent.TYPE.equals(eventType)) {
            authService.handlePreferredLocaleChanged(
                    objectMapper.treeToValue(envelope.payload(), PreferredLocaleChangedEvent.class));
        } else {
            log.debug("Ignoring unsupported event type {} on {}", eventType, USER_PROFILE_TOPIC);
        }
        ack.acknowledge();
    }
}
