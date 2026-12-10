package com.parkio.parking.application.result;

import com.parkio.parking.domain.CommunityWarning;
import com.parkio.parking.domain.ParkingSpot;
import java.time.Instant;
import java.util.UUID;

/**
 * A spot as one caller sees it.
 *
 * @param communityWarning   the warning on a listed spot with one negative report; null otherwise
 * @param parkingSessionId   the caller's parking record of their claim on this spot; null unless the
 *                           caller claimed it
 * @param claimUndoableUntil until when cancelling that record re-opens the spot; null when it cannot
 */
public record SpotView(
        ParkingSpot spot,
        CommunityWarning communityWarning,
        UUID parkingSessionId,
        Instant claimUndoableUntil) {
}
