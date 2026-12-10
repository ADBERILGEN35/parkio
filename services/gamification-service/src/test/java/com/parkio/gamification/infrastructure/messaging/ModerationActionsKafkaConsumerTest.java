package com.parkio.gamification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.gamification.application.GamificationApplicationService;
import com.parkio.gamification.application.LeaderboardEligibilityService;
import com.parkio.gamification.application.event.ModerationDecisionReversedEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.UserSuspensionChangedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** Unit tests for the moderation.action → gamification consumer: dispatch, ignore, ack. */
class ModerationActionsKafkaConsumerTest {

    // Mirrors the Spring Boot ObjectMapper the consumer is injected with (event-contracts.md).
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final GamificationApplicationService service = mock(GamificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final LeaderboardEligibilityService eligibility = mock(LeaderboardEligibilityService.class);
    private final ModerationActionsKafkaConsumer consumer =
            new ModerationActionsKafkaConsumer(service, eligibility, objectMapper);

    @Test
    void dispatchesParkingSpotRejectedByModeratorAndAcks() throws Exception {
        UUID ownerId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("caseId", UUID.randomUUID().toString());
        payload.put("parkingSpotId", UUID.randomUUID().toString());
        payload.put("ownerUserId", ownerId.toString());
        payload.put("moderatorId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");

        consumer.onMessage(record("ParkingSpotRejectedByModerator", payload), "ParkingSpotRejectedByModerator", ack);

        ArgumentCaptor<ParkingSpotRejectedByModeratorEvent> captor =
                ArgumentCaptor.forClass(ParkingSpotRejectedByModeratorEvent.class);
        verify(service).handleParkingSpotRejectedByModerator(captor.capture());
        assertThat(captor.getValue().ownerUserId()).isEqualTo(ownerId);
        verify(ack).acknowledge();
    }

    @Test
    void dispatchesAnAcceptedAppealsReversalAndAcks() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("appealId", UUID.randomUUID().toString());
        payload.put("caseId", caseId.toString());
        payload.put("userId", userId.toString());
        payload.put("targetType", "PARKING_SPOT");
        payload.put("targetId", spotId.toString());
        payload.put("resolutionAction", "REJECT");
        payload.put("occurredAt", "2026-12-10T12:00:00Z");
        payload.put("someFutureField", "ignored");

        consumer.onMessage(record("ModerationDecisionReversed", payload), null, ack);

        ArgumentCaptor<ModerationDecisionReversedEvent> captor =
                ArgumentCaptor.forClass(ModerationDecisionReversedEvent.class);
        verify(service).handleModerationDecisionReversed(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new ModerationDecisionReversedEvent(eventId,
                captor.getValue().appealId(), caseId, userId, "PARKING_SPOT", spotId, "REJECT",
                Instant.parse("2026-12-10T12:00:00Z")));
        verify(ack).acknowledge();
    }

    @Test
    void readsTheCaseReasonAndDecisionTimeOfAReversal() throws Exception {
        UUID userId = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("appealId", UUID.randomUUID().toString());
        payload.put("caseId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());
        payload.put("targetType", "USER");
        payload.put("targetId", userId.toString());
        payload.put("resolutionAction", "DEDUCT_POINTS");
        payload.put("occurredAt", "2026-12-10T12:00:00Z");
        payload.put("caseReason", "FAKE_PHOTO");
        payload.put("caseResolvedAt", "2026-12-01T08:00:00Z");

        consumer.onMessage(record("ModerationDecisionReversed", payload), null, ack);

        ArgumentCaptor<ModerationDecisionReversedEvent> captor =
                ArgumentCaptor.forClass(ModerationDecisionReversedEvent.class);
        verify(service).handleModerationDecisionReversed(captor.capture());
        assertThat(captor.getValue().caseReason()).isEqualTo("FAKE_PHOTO");
        assertThat(captor.getValue().caseResolvedAt()).isEqualTo(Instant.parse("2026-12-01T08:00:00Z"));
        verify(ack).acknowledge();
    }

    @Test
    void dispatchesUserSuspendedAndRestoredToTheLeaderboardAndAcks() throws Exception {
        UUID userId = UUID.randomUUID();

        consumer.onMessage(record("UserSuspended", userPayload(userId)), "UserSuspended", ack);
        consumer.onMessage(record("UserRestored", userPayload(userId)), null, ack);

        ArgumentCaptor<UserSuspensionChangedEvent> suspended = ArgumentCaptor.forClass(UserSuspensionChangedEvent.class);
        verify(eligibility).handleUserSuspended(suspended.capture());
        assertThat(suspended.getValue().userId()).isEqualTo(userId);
        assertThat(suspended.getValue().occurredAt()).isEqualTo(Instant.parse("2026-06-08T12:00:00Z"));
        verify(eligibility).handleUserRestored(any());
        verify(service, never()).handleParkingSpotRejectedByModerator(any());
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    @Test
    void ignoresUnknownTypesButStillAcks() throws Exception {
        consumer.onMessage(record("ParkingSpotApprovedByModerator", userPayload(UUID.randomUUID())),
                "ParkingSpotApprovedByModerator", ack);

        verify(service, never()).handleParkingSpotRejectedByModerator(any());
        verify(eligibility, never()).handleUserSuspended(any());
        verify(eligibility, never()).handleUserRestored(any());
        verify(ack).acknowledge();
    }

    private ObjectNode userPayload(UUID userId) {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", UUID.randomUUID().toString());
        payload.put("caseId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());
        payload.put("moderatorId", UUID.randomUUID().toString());
        payload.put("occurredAt", "2026-06-08T12:00:00Z");
        return payload;
    }

    private ConsumerRecord<String, String> record(String eventType, ObjectNode payload) throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", UUID.randomUUID().toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", eventType.startsWith("Parking") ? "ParkingSpot" : "User");
        envelope.put("aggregateId", UUID.randomUUID().toString());
        envelope.put("occurredAt", "2026-06-08T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.moderation.action", 0, 0L,
                UUID.randomUUID().toString(), objectMapper.writeValueAsString(envelope));
    }
}
