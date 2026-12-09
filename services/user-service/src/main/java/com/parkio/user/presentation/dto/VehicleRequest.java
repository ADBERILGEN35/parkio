package com.parkio.user.presentation.dto;

import com.parkio.user.domain.UserVehicleProfile;
import com.parkio.user.domain.VehicleType;
import jakarta.validation.constraints.Size;

/**
 * Full vehicle replacement (PUT). Both fields are optional; the plate is private
 * and never returned in a public profile. The plate is normalised before validation, so the
 * size limit applies to the value that is stored.
 */
public record VehicleRequest(
        VehicleType vehicleType,
        @Size(max = UserVehicleProfile.PLATE_MAX_LENGTH) String plate) {

    public VehicleRequest {
        plate = UserVehicleProfile.normalizePlate(plate);
    }
}
