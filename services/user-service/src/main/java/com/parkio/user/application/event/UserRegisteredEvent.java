package com.parkio.user.application.event;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.time.Instant;
import java.util.UUID;

/**
 * Inbound event DTO mirroring the payload shape published by auth-service's
 * outbox ({@code UserRegistered}). Duplicated locally on purpose — services
 * never share a domain/contract module (ai-context/01). When a Kafka consumer
 * is wired, it will deserialize the payload into this record and hand it to
 * {@code UserApplicationService.handleUserRegistered}.
 *
 * <p>{@code locale} is optional: the UI language chosen at registration ({@code tr} or {@code en}). Events
 * without it, or with another value, keep the product default. Fields this reader does not know are ignored,
 * so the producer may add fields before this reader knows them.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record UserRegisteredEvent(
        UUID eventId,
        UUID userId,
        String email,
        Instant occurredAt,
        String locale) {

    public static final String TYPE = "UserRegistered";

    public UserRegisteredEvent(UUID eventId, UUID userId, String email, Instant occurredAt) {
        this(eventId, userId, email, occurredAt, null);
    }
}
