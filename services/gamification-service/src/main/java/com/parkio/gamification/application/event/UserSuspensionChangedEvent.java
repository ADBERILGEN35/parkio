package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * The fields gamification reads from {@code UserSuspended} and {@code UserRestored}
 * (moderation-service and auth-service publish both on {@code parkio.moderation.action}).
 */
public record UserSuspensionChangedEvent(UUID eventId, UUID userId, Instant occurredAt) {
}
