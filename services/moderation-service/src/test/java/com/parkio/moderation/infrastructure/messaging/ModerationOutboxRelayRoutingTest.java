package com.parkio.moderation.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.event.ModerationDecisionReversedEvent;
import com.parkio.moderation.infrastructure.config.KafkaTopicsConfig;
import com.parkio.moderation.infrastructure.persistence.OutboxEventAppenderAdapter;
import com.parkio.moderation.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.platform.messaging.EventEnvelope;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.support.SendResult;

/** The reversal of an appealed decision goes out on the action topic, keyed by its case. */
class ModerationOutboxRelayRoutingTest {

    private static final Instant DECIDED = Instant.parse("2026-12-01T10:00:00Z");
    private static final Instant ACCEPTED = Instant.parse("2026-12-10T10:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule())
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);

    @Test
    void aReversedDecisionIsPublishedOnTheActionTopic() {
        assertThat(ModerationOutboxRelay.topicFor(ModerationDecisionReversedEvent.TYPE))
                .isEqualTo(KafkaTopicsConfig.MODERATION_ACTION);
    }

    @Test
    @SuppressWarnings("unchecked")
    void aReversedDecisionIsKeyedByItsCaseAndNamesTheReversedDecision() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        ModerationCase rejected = new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot,
                owner, ModerationReason.ILLEGAL_OR_RISKY, ModerationSeverity.CRITICAL, ModerationStatus.RESOLVED,
                null, 1, ModerationAction.REJECT, null, DECIDED, DECIDED, DECIDED, 1L);
        Appeal appeal = Appeal.create(owner, rejected.id(), "legal", ACCEPTED);
        ModerationDecisionReversedEvent event = ModerationDecisionReversedEvent.of(appeal, rejected, ACCEPTED);

        OutboxEventJpaRepository outbox = mock(OutboxEventJpaRepository.class);
        ArgumentCaptor<OutboxEventEntity> stored = ArgumentCaptor.forClass(OutboxEventEntity.class);
        new OutboxEventAppenderAdapter(outbox, objectMapper).append(event);
        verify(outbox).save(stored.capture());
        KafkaTemplate<String, Object> kafka = mock(KafkaTemplate.class);
        when(kafka.send(any(ProducerRecord.class)))
                .thenReturn(CompletableFuture.<SendResult<String, Object>>completedFuture(null));
        when(outbox.findUnpublishedBatchForUpdate(100)).thenReturn(List.of(stored.getValue()));

        new ModerationOutboxRelay(outbox, kafka, objectMapper, new SimpleMeterRegistry(), 100, 5000L, 3, 900_000L)
                .publishPending();

        ArgumentCaptor<ProducerRecord<String, Object>> sent = ArgumentCaptor.forClass(ProducerRecord.class);
        verify(kafka).send(sent.capture());
        assertThat(sent.getValue().topic()).isEqualTo(KafkaTopicsConfig.MODERATION_ACTION);
        assertThat(sent.getValue().key()).isEqualTo(rejected.id().toString());
        JsonNode payload = ((EventEnvelope) sent.getValue().value()).payload();
        assertThat(payload.get("eventId").asText()).isEqualTo(event.eventId().toString());
        assertThat(payload.get("appealId").asText()).isEqualTo(appeal.id().toString());
        assertThat(payload.get("caseId").asText()).isEqualTo(rejected.id().toString());
        assertThat(payload.get("userId").asText()).isEqualTo(owner.toString());
        assertThat(payload.get("targetType").asText()).isEqualTo("PARKING_SPOT");
        assertThat(payload.get("targetId").asText()).isEqualTo(spot.toString());
        assertThat(payload.get("resolutionAction").asText()).isEqualTo("REJECT");
        assertThat(Instant.parse(payload.get("occurredAt").asText())).isEqualTo(ACCEPTED);
        assertThat(payload.get("caseReason").asText()).isEqualTo("ILLEGAL_OR_RISKY");
        assertThat(Instant.parse(payload.get("caseResolvedAt").asText())).isEqualTo(DECIDED);
    }
}
