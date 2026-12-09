package com.parkio.gamification.domain.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a penalty takes a user below the threshold of their level. Same payload as
 * {@link UserLevelChangedEvent}, under its own type: consumers of {@code UserLevelChanged} treat
 * it as a level-up, so a decrease must not travel under that name. Consumers that do not know
 * this type ignore it. {@code aggregateVersion} follows the same ordering rule (U12).
 */
public record UserLevelDecreasedEvent(
        UUID eventId,
        UUID userId,
        int previousLevel,
        int newLevel,
        long totalPoints,
        Instant occurredAt,
        long aggregateVersion) implements GamificationEvent {

    public static final String TYPE = "UserLevelDecreased";

    public static UserLevelDecreasedEvent of(UUID userId, int previousLevel, int newLevel,
                                             long totalPoints, Instant occurredAt, long aggregateVersion) {
        return new UserLevelDecreasedEvent(UUID.randomUUID(), userId, previousLevel, newLevel,
                totalPoints, occurredAt, aggregateVersion);
    }

    @Override
    public UUID aggregateId() {
        return userId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
