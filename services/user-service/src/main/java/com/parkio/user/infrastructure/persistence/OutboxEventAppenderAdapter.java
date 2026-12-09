package com.parkio.user.infrastructure.persistence;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.user.application.port.OutboxEventAppender;
import com.parkio.user.domain.event.NotificationsSwitchChangedEvent;
import com.parkio.user.domain.event.PreferredLocaleChangedEvent;
import com.parkio.user.domain.event.UserProfileCreatedEvent;
import com.parkio.user.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.user.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.util.UUID;
import com.parkio.platform.tracing.KafkaTraceContextSupport;
import org.springframework.stereotype.Component;

/**
 * Writes domain events into the transactional outbox. Because the surrounding
 * use case is {@code @Transactional}, this insert commits atomically with the
 * profile creation (ai-context/06). {@code UserOutboxRelay} publishes unpublished
 * rows to Kafka.
 */
@Component
public class OutboxEventAppenderAdapter implements OutboxEventAppender {

    private final OutboxEventJpaRepository jpa;
    private final ObjectMapper objectMapper;

    public OutboxEventAppenderAdapter(OutboxEventJpaRepository jpa, ObjectMapper objectMapper) {
        this.jpa = jpa;
        this.objectMapper = objectMapper;
    }

    @Override
    public void append(UserProfileCreatedEvent event) {
        OutboxEventEntity entity = new OutboxEventEntity(
                UUID.randomUUID(),
                event.eventId(),
                UserProfileCreatedEvent.AGGREGATE_TYPE,
                event.userProfileId(),
                UserProfileCreatedEvent.TYPE,
                serialize(event, UserProfileCreatedEvent.TYPE),
                event.occurredAt(),
                KafkaTraceContextSupport.currentOutboxTraceContext(),
                false);
        jpa.save(entity);
    }

    /** Keyed by the authUserId (the aggregate id), so one user's switch changes stay in order (#666). */
    @Override
    public void append(NotificationsSwitchChangedEvent event) {
        OutboxEventEntity entity = new OutboxEventEntity(
                UUID.randomUUID(),
                event.eventId(),
                NotificationsSwitchChangedEvent.AGGREGATE_TYPE,
                event.authUserId(),
                NotificationsSwitchChangedEvent.TYPE,
                serialize(event, NotificationsSwitchChangedEvent.TYPE),
                event.occurredAt(),
                KafkaTraceContextSupport.currentOutboxTraceContext(),
                false);
        jpa.save(entity);
    }

    /** Keyed by the authUserId like the notifications switch, so one user's language changes stay in order. */
    @Override
    public void append(PreferredLocaleChangedEvent event) {
        OutboxEventEntity entity = new OutboxEventEntity(
                UUID.randomUUID(),
                event.eventId(),
                PreferredLocaleChangedEvent.AGGREGATE_TYPE,
                event.authUserId(),
                PreferredLocaleChangedEvent.TYPE,
                serialize(event, PreferredLocaleChangedEvent.TYPE),
                event.occurredAt(),
                KafkaTraceContextSupport.currentOutboxTraceContext(),
                false);
        jpa.save(entity);
    }

    private String serialize(Object event, String type) {
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Failed to serialize " + type + " event", e);
        }
    }
}
