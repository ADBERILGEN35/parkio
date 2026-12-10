package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ParkingSpotRejectedByModerator} payload
 * (event-contracts.md). Contracts are duplicated, never shared (ai-context/01).
 *
 * <p>{@code ownerUserId} is the spot owner when moderation names one: a moderator's rejection
 * through a case names the owner whatever opened the case; a review-queue decision names nobody.
 * The handler applies the owner penalty only when it is present, so what opened the case does not
 * matter here.
 */
public record ParkingSpotRejectedByModeratorEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        UUID moderatorUserId,
        UUID moderationCaseId,
        String reason,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotRejectedByModerator";
}
