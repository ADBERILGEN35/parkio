package com.parkio.user.application.result;

import java.time.Instant;
import java.util.UUID;

/**
 * A claimed return check. {@code claimedAt} is the instant user-service stored for this claim; the check's
 * completion carries it back, so it applies only while this claim is still the plan's current claim (#787).
 */
public record SmartReturnCheckCandidate(
        UUID userId,
        double homeLatitude,
        double homeLongitude,
        String homeLabel,
        int radiusMeters,
        Instant expectedReturnAt,
        boolean claimRetried,
        Instant claimedAt) {
}
