package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.auth.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** Verifies the outbox row carries the event's eventId in its dedicated event_id column. */
class OutboxEventAppenderAdapterTest {

    private final OutboxEventJpaRepository jpa = mock(OutboxEventJpaRepository.class);
    private final ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());
    private final OutboxEventAppenderAdapter adapter = new OutboxEventAppenderAdapter(jpa, objectMapper);

    @Test
    void persistsPayloadEventIdIntoEventIdColumn() {
        UUID eventId = UUID.randomUUID();
        UserRegisteredEvent event = new UserRegisteredEvent(
                eventId, UUID.randomUUID(), "rider@parkio.example", Instant.parse("2026-06-08T12:00:00Z"), "tr");

        adapter.append(event);

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa).save(captor.capture());
        assertThat(captor.getValue().getEventId()).isEqualTo(eventId);
    }

    /** The payload other services read (event-contracts.md): its field names, the language as a lower-case code. */
    @Test
    void registrationPayloadCarriesTheDocumentedFields() throws Exception {
        UUID userId = UUID.randomUUID();

        adapter.append(UserRegisteredEvent.of(
                userId, "rider@parkio.example", EmailLocale.EN, Instant.parse("2026-06-08T12:00:00Z"), "Rider One"));

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa).save(captor.capture());
        JsonNode payload = objectMapper.readTree(captor.getValue().getPayload());
        assertThat(payload.fieldNames()).toIterable()
                .containsExactlyInAnyOrder("eventId", "userId", "email", "occurredAt", "locale", "displayName");
        assertThat(payload.get("userId").asText()).isEqualTo(userId.toString());
        assertThat(payload.get("email").asText()).isEqualTo("rider@parkio.example");
        assertThat(payload.get("locale").asText()).isEqualTo("en");
        assertThat(payload.get("displayName").asText()).isEqualTo("Rider One");
    }

    /** D-D5: without a name the field is null (consumers fall back to their default). */
    @Test
    void registrationPayloadWithoutANameCarriesNone() throws Exception {
        adapter.append(UserRegisteredEvent.of(
                UUID.randomUUID(), "rider@parkio.example", EmailLocale.TR, Instant.parse("2026-06-08T12:00:00Z")));

        ArgumentCaptor<OutboxEventEntity> captor = ArgumentCaptor.forClass(OutboxEventEntity.class);
        verify(jpa).save(captor.capture());
        JsonNode payload = objectMapper.readTree(captor.getValue().getPayload());
        assertThat(payload.path("displayName").isNull() || payload.path("displayName").isMissingNode()).isTrue();
    }

    /** AUTHINF-11: erasure rewrites the stored registration events: tombstone address, no name. */
    @Test
    void erasureRewritesTheStoredRegistrationEvents() throws Exception {
        UUID userId = UUID.randomUUID();
        UserRegisteredEvent event = UserRegisteredEvent.of(
                userId, "rider@parkio.example", EmailLocale.EN, Instant.parse("2026-06-08T12:00:00Z"), "Rider One");
        OutboxEventEntity row = new OutboxEventEntity(UUID.randomUUID(), event.eventId(), "AuthUser", userId,
                UserRegisteredEvent.TYPE, objectMapper.writeValueAsString(event), event.occurredAt(), false);
        org.mockito.Mockito.when(jpa.findByAggregateIdAndEventType(userId, UserRegisteredEvent.TYPE))
                .thenReturn(java.util.List.of(row));
        org.mockito.Mockito.when(jpa.replacePayload(org.mockito.ArgumentMatchers.eq(row.getId()),
                org.mockito.ArgumentMatchers.anyString())).thenReturn(1);

        int rewritten = adapter.forgetRegistrationDetails(userId, "erased-" + userId + "@invalid.localhost");

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(jpa).replacePayload(org.mockito.ArgumentMatchers.eq(row.getId()), payload.capture());
        JsonNode stored = objectMapper.readTree(payload.getValue());
        assertThat(rewritten).isEqualTo(1);
        assertThat(stored.get("email").asText()).isEqualTo("erased-" + userId + "@invalid.localhost");
        assertThat(stored.get("displayName").isNull()).isTrue();
        assertThat(stored.get("userId").asText()).isEqualTo(userId.toString());
        assertThat(payload.getValue()).doesNotContain("rider@parkio.example").doesNotContain("Rider One");
    }

    /**
     * #994 review N4, AUTHINF-11: erasure also rewrites the account's stored UserRegistrationRestarted rows: the
     * name becomes null; a row that already has none is left as it is and not counted.
     */
    @Test
    void erasureRewritesTheStoredRestartedRegistrationEvents() throws Exception {
        UUID userId = UUID.randomUUID();
        com.parkio.auth.domain.event.UserRegistrationRestartedEvent named =
                com.parkio.auth.domain.event.UserRegistrationRestartedEvent.of(
                        userId, "Rider Two", EmailLocale.EN, Instant.parse("2026-06-08T12:00:00Z"));
        com.parkio.auth.domain.event.UserRegistrationRestartedEvent unnamed =
                com.parkio.auth.domain.event.UserRegistrationRestartedEvent.of(
                        userId, null, EmailLocale.TR, Instant.parse("2026-06-08T13:00:00Z"));
        String type = com.parkio.auth.domain.event.UserRegistrationRestartedEvent.TYPE;
        OutboxEventEntity namedRow = new OutboxEventEntity(UUID.randomUUID(), named.eventId(), "AuthUser", userId,
                type, objectMapper.writeValueAsString(named), named.occurredAt(), true);
        OutboxEventEntity unnamedRow = new OutboxEventEntity(UUID.randomUUID(), unnamed.eventId(), "AuthUser",
                userId, type, objectMapper.writeValueAsString(unnamed), unnamed.occurredAt(), false);
        org.mockito.Mockito.when(jpa.findByAggregateIdAndEventType(userId, UserRegisteredEvent.TYPE))
                .thenReturn(java.util.List.of());
        org.mockito.Mockito.when(jpa.findByAggregateIdAndEventType(userId, type))
                .thenReturn(java.util.List.of(namedRow, unnamedRow));
        org.mockito.Mockito.when(jpa.replacePayload(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyString())).thenReturn(1);

        int rewritten = adapter.forgetRegistrationDetails(userId, "erased-" + userId + "@invalid.localhost");

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(jpa).replacePayload(org.mockito.ArgumentMatchers.eq(namedRow.getId()), payload.capture());
        verify(jpa, org.mockito.Mockito.never()).replacePayload(
                org.mockito.ArgumentMatchers.eq(unnamedRow.getId()), org.mockito.ArgumentMatchers.anyString());
        JsonNode stored = objectMapper.readTree(payload.getValue());
        assertThat(rewritten).isEqualTo(1);
        assertThat(stored.get("displayName").isNull()).isTrue();
        assertThat(stored.get("locale").asText()).isEqualTo("en");
        assertThat(stored.get("eventId").asText()).isEqualTo(named.eventId().toString());
        assertThat(payload.getValue()).doesNotContain("Rider Two");
    }
}
