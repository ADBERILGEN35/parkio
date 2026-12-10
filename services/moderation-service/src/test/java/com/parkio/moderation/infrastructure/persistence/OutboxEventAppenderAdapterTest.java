package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.moderation.domain.event.AppealResolvedEvent;
import com.parkio.moderation.domain.event.ParkingSpotApprovedByModeratorEvent;
import com.parkio.moderation.domain.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.moderation.domain.event.UserSuspendedEvent;
import com.parkio.moderation.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.moderation.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

/** Verifies the outbox row carries the event's eventId in its dedicated event_id column. */
class OutboxEventAppenderAdapterTest {

    private final OutboxEventJpaRepository jpa = mock(OutboxEventJpaRepository.class);
    private final ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());
    private final OutboxEventAppenderAdapter adapter = new OutboxEventAppenderAdapter(jpa, objectMapper);

    @Test
    void persistsPayloadEventIdIntoEventIdColumn() {
        UUID eventId = UUID.randomUUID();
        UserSuspendedEvent event = new UserSuspendedEvent(
                eventId, UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                Instant.parse("2026-06-08T12:00:00Z"), "ABUSE_REPORT");

        adapter.append(event);

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa).save(captor.capture());
        assertThat(captor.getValue().getEventId()).isEqualTo(eventId);
    }

    @Test
    void spotDecisionPayloadsSayWhetherTheDecisionCameFromTheReviewQueue() throws Exception {
        // parking-service reads this field by name to apply a queue decision only to a spot
        // that is still waiting in PENDING_REVIEW (#808).
        Instant at = Instant.parse("2026-12-03T10:00:00Z");
        adapter.append(ParkingSpotApprovedByModeratorEvent.of(UUID.randomUUID(), UUID.randomUUID(),
                null, UUID.randomUUID(), "AI_UNCERTAIN", at, true));
        adapter.append(ParkingSpotRejectedByModeratorEvent.of(UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), "ILLEGAL_OR_RISKY", at, false));

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa, Mockito.times(2)).save(captor.capture());
        JsonNode approval = objectMapper.readTree(captor.getAllValues().get(0).getPayload());
        JsonNode rejection = objectMapper.readTree(captor.getAllValues().get(1).getPayload());
        assertThat(approval.path("fromReviewQueue").isBoolean()).isTrue();
        assertThat(approval.path("fromReviewQueue").booleanValue()).isTrue();
        assertThat(rejection.path("fromReviewQueue").isBoolean()).isTrue();
        assertThat(rejection.path("fromReviewQueue").booleanValue()).isFalse();
    }

    @Test
    void appealResolvedPayloadsSayWhetherTheAppealRestoredTheAccount() throws Exception {
        // notification-service reads this field by name to tell the appeal's outcome (C3 amendment "Appeal outcome").
        Instant at = Instant.parse("2026-12-11T00:10:00Z");
        adapter.append(new AppealResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), true, at, true));
        adapter.append(new AppealResolvedEvent(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), true, at, false));

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa, Mockito.times(2)).save(captor.capture());
        JsonNode restored = objectMapper.readTree(captor.getAllValues().get(0).getPayload());
        JsonNode liftedNothing = objectMapper.readTree(captor.getAllValues().get(1).getPayload());
        assertThat(restored.path("accountRestored").isBoolean()).isTrue();
        assertThat(restored.path("accountRestored").booleanValue()).isTrue();
        assertThat(liftedNothing.path("accountRestored").isBoolean()).isTrue();
        assertThat(liftedNothing.path("accountRestored").booleanValue()).isFalse();
    }
}
