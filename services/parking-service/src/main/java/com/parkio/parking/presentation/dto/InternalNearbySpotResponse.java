package com.parkio.parking.presentation.dto;

import com.parkio.parking.domain.ParkingSpot;
import java.time.Instant;
import java.util.UUID;

/**
 * One spot of {@code GET /internal/parking/spots/nearby}: what Smart Return reads, under the names of
 * {@link PublicSpotResponse}, so its client reads the answer of either path.
 */
public record InternalNearbySpotResponse(UUID id, String addressText, String status, Instant expiresAt) {

    public static InternalNearbySpotResponse from(ParkingSpot spot) {
        return new InternalNearbySpotResponse(
                spot.id(), spot.addressText(), spot.status().name(), spot.expiresAt());
    }
}
