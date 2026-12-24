package com.parkio.gamification.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.gamification.application.GamificationApplicationService;
import com.parkio.gamification.application.event.ModerationCaseResolvedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;

/**
 * A decision that takes points or trust from an account reaches the service that takes them. An event that this
 * consumer does not know is acknowledged, so a wrong name, topic or field would lose the penalty without a trace.
 */
class ModerationCaseKafkaConsumerTest {

    /** As moderation-service writes it: the fields of its ModerationCaseResolvedEvent. */
    private static final String PAYLOAD = """
            {"eventId": "00000000-0000-4000-8000-000000000001",
             "caseId": "00000000-0000-4000-8000-000000000002",
             "targetType": "USER", "targetId": "00000000-0000-4000-8000-000000000003",
             "action": "DEDUCT_POINTS", "reason": "FAKE_PHOTO",
             "moderatorId": "00000000-0000-4000-8000-000000000004",
             "occurredAt": "2026-12-24T09:30:00Z", "appealable": true}
            """;

    // The settings of the ObjectMapper that Spring Boot gives to the consumer.
    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final GamificationApplicationService service = mock(GamificationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ModerationCaseKafkaConsumer consumer = new ModerationCaseKafkaConsumer(service, objectMapper);

    @Test
    void readsTheTopicOfTheSender() throws Exception {
        KafkaListener listener = ModerationCaseKafkaConsumer.class
                .getMethod("onMessage", ConsumerRecord.class, String.class, Acknowledgment.class)
                .getAnnotation(KafkaListener.class);

        assertThat(listener.topics()).containsExactly("parkio.moderation.case");
    }

    @Test
    void handsAnAccountDecisionToTheServiceThatTakesThePenalty() throws Exception {
        consumer.onMessage(record("ModerationCaseResolved"), "ModerationCaseResolved", ack);

        verify(service).handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.fromString("00000000-0000-4000-8000-000000000001"),
                UUID.fromString("00000000-0000-4000-8000-000000000002"),
                "USER", UUID.fromString("00000000-0000-4000-8000-000000000003"), "DEDUCT_POINTS", "FAKE_PHOTO",
                UUID.fromString("00000000-0000-4000-8000-000000000004"), Instant.parse("2026-12-24T09:30:00Z")));
        verify(ack).acknowledge();
    }

    @Test
    void takesTheTypeFromTheEnvelopeWhenThereIsNoHeader() throws Exception {
        consumer.onMessage(record("ModerationCaseResolved"), null, ack);

        verify(service).handleModerationCaseResolved(any());
        verify(ack).acknowledge();
    }

    @Test
    void acknowledgesOtherEventsOfTheTopicWithoutUsingThem() throws Exception {
        consumer.onMessage(record("ModerationCaseOpened"), "ModerationCaseOpened", ack);

        verifyNoInteractions(service);
        verify(ack).acknowledge();
    }

    @Test
    void leavesAnEventThatFailedToBeDeliveredAgain() {
        doThrow(new IllegalStateException("database unavailable")).when(service).handleModerationCaseResolved(any());

        assertThatThrownBy(() -> consumer.onMessage(record("ModerationCaseResolved"), "ModerationCaseResolved", ack))
                .isInstanceOf(IllegalStateException.class);
        verify(ack, never()).acknowledge();
    }

    private static ConsumerRecord<String, String> record(String eventType) {
        String envelope = """
                {"eventId": "%s", "eventType": "%s", "aggregateType": "ModerationCase",
                 "aggregateId": "00000000-0000-4000-8000-000000000002",
                 "occurredAt": "2026-12-24T09:30:00Z", "version": 1, "payload": %s}
                """.formatted("00000000-0000-4000-8000-000000000001", eventType, PAYLOAD);
        return new ConsumerRecord<>("parkio.moderation.case", 0, 0L, "00000000-0000-4000-8000-000000000002", envelope);
    }
}
