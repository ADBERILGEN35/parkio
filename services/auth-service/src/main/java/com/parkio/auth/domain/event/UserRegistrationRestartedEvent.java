package com.parkio.auth.domain.event;

import com.parkio.auth.domain.EmailLocale;
import java.time.Instant;
import java.util.UUID;

/**
 * D-D3 amendment (e): a registration of an address whose account is still unverified started that account's
 * registration again, so the profile takes this registration's name and language. Published on the topic of
 * {@link UserRegisteredEvent}, keyed by the same account id, so it follows the account's {@code UserRegistered}.
 *
 * <p>{@code displayName} is the name typed at this registration when the same person registered again (the same
 * password), and null when the account was cleared for a different password: a stranger's text never reaches the
 * owner's profile, and null means the default name. Carries no address.
 */
public record UserRegistrationRestartedEvent(
        UUID eventId,
        UUID userId,
        String displayName,
        String locale,
        Instant occurredAt) {

    public static final String TYPE = "UserRegistrationRestarted";
    public static final String AGGREGATE_TYPE = UserRegisteredEvent.AGGREGATE_TYPE;

    public static UserRegistrationRestartedEvent of(UUID userId, String displayName, EmailLocale locale,
                                                    Instant occurredAt) {
        return new UserRegistrationRestartedEvent(UUID.randomUUID(), userId, displayName, locale.code(), occurredAt);
    }
}
