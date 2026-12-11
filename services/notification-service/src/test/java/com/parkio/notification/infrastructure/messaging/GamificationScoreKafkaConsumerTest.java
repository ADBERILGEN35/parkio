package com.parkio.notification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.notification.application.NotificationApplicationService;
import com.parkio.notification.application.event.PointsDeductedEvent;
import com.parkio.notification.application.event.PointsEarnedEvent;
import com.parkio.notification.application.event.TrustScoreUpdatedEvent;
import com.parkio.notification.application.event.UserLevelChangedEvent;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the gamification→notification consumer: dispatch, ignore, ack. */
class GamificationScoreKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final NotificationApplicationService service = mock(NotificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final GamificationScoreKafkaConsumer consumer =
            new GamificationScoreKafkaConsumer(service, objectMapper);

    @Test
    void dispatchesPointsEarnedToHandlerAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("userId", userId.toString());
        payload.put("points", 25);
        payload.put("sourceType", "PARKING_VERIFIED");
        payload.put("totalPoints", 125);
        payload.put("relatedEventId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, userId, "PointsEarned", payload), "PointsEarned", ack);

        ArgumentCaptor<PointsEarnedEvent> captor = ArgumentCaptor.forClass(PointsEarnedEvent.class);
        verify(service).handlePointsEarned(captor.capture());
        assertThat(captor.getValue().eventId()).isEqualTo(eventId);
        assertThat(captor.getValue().userId()).isEqualTo(userId);
        assertThat(captor.getValue().sourceType()).isEqualTo("PARKING_VERIFIED");
        verify(ack).acknowledge();
    }

    /** C16: gamification-service marks what it gives or takes back; an older producer sends no marker. */
    @Test
    void readsTheRefundMarkerOfPointsAndTrust() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID relatedEventId = UUID.randomUUID();
        ObjectNode deducted = objectMapper.createObjectNode();
        deducted.put("eventId", UUID.randomUUID().toString());
        deducted.put("userId", userId.toString());
        deducted.put("points", 10);
        deducted.put("sourceType", "PARKING_CLAIMED");
        deducted.put("totalPoints", 90);
        deducted.put("relatedEventId", relatedEventId.toString());
        deducted.put("occurredAt", "2026-12-09T10:00:00Z");
        deducted.put("refund", true);
        ObjectNode trust = objectMapper.createObjectNode();
        trust.put("eventId", UUID.randomUUID().toString());
        trust.put("userId", userId.toString());
        trust.put("previousScore", 61);
        trust.put("newScore", 60);
        trust.put("reason", "TRUST_SPOT_CLAIMED_OWNER");
        trust.put("relatedEventId", relatedEventId.toString());
        trust.put("occurredAt", "2026-12-09T10:00:00Z");

        consumer.onMessage(record(UUID.randomUUID(), userId, "PointsDeducted", deducted), "PointsDeducted", ack);
        consumer.onMessage(record(UUID.randomUUID(), userId, "TrustScoreUpdated", trust), "TrustScoreUpdated", ack);

        ArgumentCaptor<PointsDeductedEvent> points = ArgumentCaptor.forClass(PointsDeductedEvent.class);
        verify(service).handlePointsDeducted(points.capture());
        assertThat(points.getValue().isRefund()).isTrue();
        assertThat(points.getValue().relatedEventId()).isEqualTo(relatedEventId);
        ArgumentCaptor<TrustScoreUpdatedEvent> score = ArgumentCaptor.forClass(TrustScoreUpdatedEvent.class);
        verify(service).handleTrustScoreUpdated(score.capture());
        assertThat(score.getValue().isRefund()).isFalse();
        assertThat(score.getValue().refund()).isNull();
    }

    @Test
    void dispatchesUserLevelChangedToHandlerAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("userId", userId.toString());
        payload.put("previousLevel", 2);
        payload.put("newLevel", 3);
        payload.put("totalPoints", 320);
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, userId, "UserLevelChanged", payload), "UserLevelChanged", ack);

        ArgumentCaptor<UserLevelChangedEvent> captor = ArgumentCaptor.forClass(UserLevelChangedEvent.class);
        verify(service).handleUserLevelChanged(captor.capture());
        assertThat(captor.getValue().newLevel()).isEqualTo(3);
        verify(ack).acknowledge();
    }

    @Test
    void ignoresContributionScoreUpdatedButStillAcks() throws Exception {
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());
        payload.put("contributionScore", 42);
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(UUID.randomUUID(), userId, "ContributionScoreUpdated", payload),
                "ContributionScoreUpdated", ack);

        verify(service, never()).handlePointsEarned(any());
        verify(service, never()).handlePointsDeducted(any());
        verify(service, never()).handleUserLevelChanged(any());
        verify(ack).acknowledge();
    }

    @Test
    void dispatchesTrustScoreUpdatedToHandlerAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("userId", userId.toString());
        payload.put("previousScore", 100);
        payload.put("newScore", 85);
        payload.put("reason", "MODERATION_PENALTY");
        payload.put("relatedEventId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record(eventId, userId, "TrustScoreUpdated", payload), "TrustScoreUpdated", ack);

        verify(service).handleTrustScoreUpdated(any());
        verify(ack).acknowledge();
    }

    private ConsumerRecord<String, String> record(UUID eventId, UUID userId, String eventType, ObjectNode payload)
            throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "GamificationUser");
        envelope.put("aggregateId", userId.toString());
        envelope.put("occurredAt", "2026-06-08T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.gamification.score", 0, 0L,
                userId.toString(), objectMapper.writeValueAsString(envelope));
    }
}
