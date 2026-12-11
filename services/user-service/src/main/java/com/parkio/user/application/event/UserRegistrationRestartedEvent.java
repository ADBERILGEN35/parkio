package com.parkio.user.application.event;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.time.Instant;
import java.util.UUID;

/**
 * Inbound event DTO mirroring auth-service's {@code UserRegistrationRestarted} (D-D3 amendment (e)): a
 * registration of an address whose account was still unverified started that account's registration again. The
 * profile takes {@code displayName} (null, or a name the profile rule refuses, means the default name) and
 * {@code locale}. Same topic and key as {@code UserRegistered}. Fields this reader does not know are ignored.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record UserRegistrationRestartedEvent(
        UUID eventId,
        UUID userId,
        String displayName,
        String locale,
        Instant occurredAt) {

    public static final String TYPE = "UserRegistrationRestarted";
}
