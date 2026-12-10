package com.parkio.moderation.infrastructure.messaging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.event.AccountSuspendedEvent;
import com.parkio.moderation.domain.event.UserSuspendedEvent;
import java.time.Instant;
import java.util.UUID;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.support.Acknowledgment;

/** The action-topic consumer records admin-panel suspensions and ignores this service's own events. */
class ModerationActionsKafkaConsumerTest {

    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
    private final ModerationApplicationService service = mock(ModerationApplicationService.class);
    private final Acknowledgment ack = mock(Acknowledgment.class);
    private final ModerationActionsKafkaConsumer consumer = new ModerationActionsKafkaConsumer(service, objectMapper);

    @Test
    void anAdminPanelSuspensionIsHandedOnAndAcked() throws Exception {
        UUID eventId = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        UUID user = UUID.randomUUID();
        UUID admin = UUID.randomUUID();
        ObjectNode payload = objectMapper.createObjectNode();
        payload.put("eventId", eventId.toString());
        payload.put("caseId", caseId.toString());
        payload.put("userId", user.toString());
        payload.put("moderatorId", admin.toString());
        payload.put("occurredAt", "2026-12-10T10:00:00Z");
        payload.put("origin", "ADMIN_PANEL");

        consumer.onMessage(record(user, "UserSuspended", payload), "UserSuspended", ack);

        ArgumentCaptor<AccountSuspendedEvent> captor = ArgumentCaptor.forClass(AccountSuspendedEvent.class);
        verify(service).handleAccountSuspended(captor.capture());
        assertThat(captor.getValue()).isEqualTo(new AccountSuspendedEvent(eventId, caseId, user, admin,
                Instant.parse("2026-12-10T10:00:00Z"), "ADMIN_PANEL"));
        verify(ack).acknowledge();
    }

    @Test
    void thisServicesOwnEventsAreIgnoredButAcked() throws Exception {
        // Its own UserSuspended, exactly as the relay publishes it: no origin, the case's reason.
        UserSuspendedEvent own = UserSuspendedEvent.of(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                Instant.parse("2026-12-10T10:00:00Z"), "ABUSE_REPORT");
        consumer.onMessage(record(own.userId(), "UserSuspended", objectMapper.valueToTree(own)), "UserSuspended", ack);
        for (String type : java.util.List.of("UserRestored", "ParkingSpotRejectedByModerator",
                "ParkingSpotApprovedByModerator", "ModerationDecisionReversed")) {
            ObjectNode payload = objectMapper.createObjectNode();
            payload.put("eventId", UUID.randomUUID().toString());
            payload.put("origin", "ADMIN_PANEL");
            consumer.onMessage(record(UUID.randomUUID(), type, payload), type, ack);
        }

        verify(service, never()).handleAccountSuspended(any());
        verify(ack, times(5)).acknowledge();
    }

    private ConsumerRecord<String, String> record(UUID key, String eventType, ObjectNode payload) throws Exception {
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", UUID.randomUUID().toString());
        envelope.put("eventType", eventType);
        envelope.put("aggregateType", "User");
        envelope.put("aggregateId", key.toString());
        envelope.put("occurredAt", "2026-12-10T10:00:00Z");
        envelope.put("version", 1);
        envelope.set("payload", payload);
        return new ConsumerRecord<>("parkio.moderation.action", 0, 0L, key.toString(),
                objectMapper.writeValueAsString(envelope));
    }
}
