package com.parkio.parking.infrastructure.messaging;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.parking.application.ParkingApplicationService;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.support.Acknowledgment;

class ModerationActionsKafkaConsumerTest {

    private final ParkingApplicationService parking = mock(ParkingApplicationService.class);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final Clock clock =
            Clock.fixed(Instant.parse("2026-06-09T12:00:00Z"), ZoneOffset.UTC);
    private final ModerationActionsKafkaConsumer consumer =
            new ModerationActionsKafkaConsumer(parking, jdbc, objectMapper, clock);

    /** The moderator every test event names: parking-service ignores a decision by the spot's owner. */
    private static final UUID MODERATOR = UUID.fromString("00000000-0000-4000-8000-0000000000aa");

    @Test
    void appliesModeratorRejectionOnceAndAcknowledges() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("ParkingSpotRejectedByModerator"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1, 0);
        ConsumerRecord<String, String> record = record(eventId, spotId);

        consumer.onMessage(record, "ParkingSpotRejectedByModerator", null, ack);
        consumer.onMessage(record, "ParkingSpotRejectedByModerator", null, ack);

        verify(parking).rejectSpotByModerator(
                org.mockito.ArgumentMatchers.eq(spotId),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.isNull());
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    @Test
    void ignoresUnsupportedModerationAction() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();

        // A restored account brings none of its ended spots back.
        consumer.onMessage(record(eventId, spotId), "UserRestored", null, ack);

        verify(parking, never()).rejectSpotByModerator(
                org.mockito.ArgumentMatchers.eq(spotId),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
        verify(ack).acknowledge();
    }

    @Test
    void appliesModeratorApprovalOnceAndAcknowledges() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("ParkingSpotApprovedByModerator"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1, 0);
        ConsumerRecord<String, String> record = record(eventId, spotId);

        // Delivered twice: the inbox claim admits only the first.
        consumer.onMessage(record, "ParkingSpotApprovedByModerator", null, ack);
        consumer.onMessage(record, "ParkingSpotApprovedByModerator", null, ack);

        verify(parking).approveSpotByModerator(
                org.mockito.ArgumentMatchers.eq(spotId),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq(Instant.parse("2026-06-09T12:00:00Z")),
                org.mockito.ArgumentMatchers.eq(MODERATOR));
        // Without fromReviewQueue (events written before #808) it is a decision on a case.
        verify(parking, never()).approveSpotFromReviewQueue(
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
        verify(parking, never()).rejectSpotByModerator(
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    @Test
    void sendsAReviewQueueApprovalToTheReviewQueuePath() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("ParkingSpotApprovedByModerator"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1);

        consumer.onMessage(record(eventId, spotId, true), "ParkingSpotApprovedByModerator", null, ack);

        // #808: parking-service applies a queue decision only to a spot still in PENDING_REVIEW.
        // The approving moderator goes along, so an approval by the spot's owner is ignored.
        verify(parking).approveSpotFromReviewQueue(
                spotId, eventId, Instant.parse("2026-06-09T12:00:00Z"), MODERATOR);
        verify(parking, never()).approveSpotByModerator(
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
        verify(ack).acknowledge();
    }

    @Test
    void sendsAReviewQueueRejectionToTheReviewQueuePath() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("ParkingSpotRejectedByModerator"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1);

        consumer.onMessage(record(eventId, spotId, true), "ParkingSpotRejectedByModerator", null, ack);

        verify(parking).rejectSpotFromReviewQueue(
                org.mockito.ArgumentMatchers.eq(spotId),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq(Instant.parse("2026-06-09T12:00:00Z")),
                org.mockito.ArgumentMatchers.eq(MODERATOR));
        verify(parking, never()).rejectSpotByModerator(
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
        verify(ack).acknowledge();
    }

    @Test
    void treatsADecisionMarkedAsNotFromTheQueueAsADecisionOnACase() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("ParkingSpotApprovedByModerator"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1);

        consumer.onMessage(record(eventId, spotId, false), "ParkingSpotApprovedByModerator", null, ack);

        verify(parking).approveSpotByModerator(spotId, eventId, Instant.parse("2026-06-09T12:00:00Z"), MODERATOR);
        verify(parking, never()).approveSpotFromReviewQueue(
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any());
    }

    @Test
    void userSuspendedEndsTheOwnersOpenSpotsOnce() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        when(jdbc.update(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq(eventId),
                org.mockito.ArgumentMatchers.eq("UserSuspended"),
                org.mockito.ArgumentMatchers.any()))
                .thenReturn(1, 0);
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("caseId", UUID.randomUUID().toString());
        payload.put("userId", userId.toString());
        payload.put("moderatorId", MODERATOR.toString());
        payload.put("occurredAt", "2026-06-09T12:00:00Z");
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", "UserSuspended");
        envelope.put("aggregateType", "User");
        envelope.put("aggregateId", userId.toString());
        envelope.put("occurredAt", "2026-06-09T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        ConsumerRecord<String, String> record = new ConsumerRecord<>(ModerationActionsKafkaConsumer.TOPIC, 0, 0,
                userId.toString(), objectMapper.writeValueAsString(envelope));

        consumer.onMessage(record, "UserSuspended", null, ack);
        consumer.onMessage(record, "UserSuspended", null, ack);

        verify(parking).endOpenSpotsOfSuspendedOwner(userId, Instant.parse("2026-06-09T12:00:00Z"));
        verify(ack, org.mockito.Mockito.times(2)).acknowledge();
    }

    @Test
    void acknowledgesTheRecordOnlyAfterTheTransactionCommits() throws Exception {
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        try {
            consumer.onMessage(record(UUID.randomUUID(), UUID.randomUUID()), "UserRestored", null, ack);

            verify(ack, never()).acknowledge();
            org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()
                    .forEach(org.springframework.transaction.support.TransactionSynchronization::afterCommit);
            verify(ack).acknowledge();
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void aTransactionThatFailsAtCommitLeavesTheRecordUnacknowledged() throws Exception {
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        try {
            consumer.onMessage(record(UUID.randomUUID(), UUID.randomUUID()), "UserRestored", null, ack);
            org.springframework.transaction.support.TransactionSynchronizationManager.getSynchronizations()
                    .forEach(sync -> sync.afterCompletion(
                            org.springframework.transaction.support.TransactionSynchronization.STATUS_ROLLED_BACK));

            verify(ack, never()).acknowledge();
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.clearSynchronization();
        }
    }

    private ConsumerRecord<String, String> record(UUID eventId, UUID spotId) throws Exception {
        return record(eventId, spotId, null);
    }

    /** {@code fromReviewQueue} null leaves the field out, as events written before #808 do. */
    private ConsumerRecord<String, String> record(UUID eventId, UUID spotId, Boolean fromReviewQueue)
            throws Exception {
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("parkingSpotId", spotId.toString());
        payload.put("ownerUserId", UUID.randomUUID().toString());
        payload.put("moderatorUserId", MODERATOR.toString());
        payload.put("moderationCaseId", UUID.randomUUID().toString());
        payload.put("reason", "ILLEGAL_OR_RISKY");
        payload.put("occurredAt", "2026-06-09T12:00:00Z");
        if (fromReviewQueue != null) {
            payload.put("fromReviewQueue", fromReviewQueue);
        }

        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", "ParkingSpotRejectedByModerator");
        envelope.put("aggregateType", "ParkingSpot");
        envelope.put("aggregateId", spotId.toString());
        envelope.put("occurredAt", "2026-06-09T12:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>(ModerationActionsKafkaConsumer.TOPIC, 0, 0,
                spotId.toString(), objectMapper.writeValueAsString(envelope));
    }
}
