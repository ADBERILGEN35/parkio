package com.parkio.user.presentation.dto;

import com.parkio.user.domain.VehicleType;

/**
 * Full vehicle replacement (PUT). Both fields are optional; the plate is private
 * and never returned in a public profile. The plate rule (normalisation, 2 to 10 letters or digits, a
 * stored plate sent back unchanged is kept) needs the stored plate, so the domain applies it and a
 * refusal is the same field error as bean validation.
 */
public record VehicleRequest(
        VehicleType vehicleType,
        String plate) {
}
