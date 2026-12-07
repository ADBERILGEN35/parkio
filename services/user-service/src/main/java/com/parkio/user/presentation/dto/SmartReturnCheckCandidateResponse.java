package com.parkio.user.presentation.dto;

import com.parkio.user.application.result.SmartReturnCheckCandidate;
import java.time.Instant;
import java.util.UUID;

/**
 * A claimed return check for notification-service. {@code claimedAt} is the claim's instant, which the
 * check sends back when it completes (#787).
 */
public record SmartReturnCheckCandidateResponse(
        UUID userId,
        double homeLatitude,
        double homeLongitude,
        String homeLabel,
        int radiusMeters,
        Instant expectedReturnAt,
        boolean claimRetried,
        Instant claimedAt) {

    public static SmartReturnCheckCandidateResponse from(SmartReturnCheckCandidate candidate) {
        return new SmartReturnCheckCandidateResponse(candidate.userId(), candidate.homeLatitude(),
                candidate.homeLongitude(), candidate.homeLabel(), candidate.radiusMeters(),
                candidate.expectedReturnAt(), candidate.claimRetried(), candidate.claimedAt());
    }
}
