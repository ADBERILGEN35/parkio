package com.parkio.user.domain;

import java.util.Objects;
import java.util.UUID;

/**
 * A user's optional vehicle profile (1:1 with a {@link UserProfile}). Both the
 * type and plate are optional. The {@code plate} is private — it must never be
 * exposed in a public profile.
 */
public final class UserVehicleProfile {

    /**
     * The column's limit ({@code user_vehicle_profiles.plate VARCHAR(16)}). Plates saved before the
     * {@link ContactFormat} rule can use it; the rule itself stores at most 10 characters.
     */
    public static final int PLATE_MAX_LENGTH = 16;

    private final UUID id;
    private final UUID userProfileId;
    private VehicleType vehicleType;
    private String plate;
    private final Long version;

    public UserVehicleProfile(UUID id,
                              UUID userProfileId,
                              VehicleType vehicleType,
                              String plate,
                              Long version) {
        this.id = Objects.requireNonNull(id, "id");
        this.userProfileId = Objects.requireNonNull(userProfileId, "userProfileId");
        this.vehicleType = vehicleType;
        this.plate = blankToNull(plate);
        this.version = version;
    }

    /** Creates a vehicle profile (used by the PUT upsert when none exists yet). */
    public static UserVehicleProfile create(UUID userProfileId, VehicleType vehicleType, String plate) {
        return new UserVehicleProfile(UUID.randomUUID(), userProfileId, vehicleType, acceptPlate(plate, null), null);
    }

    /**
     * Replaces the vehicle details (PUT semantics — both fields are set as given). A plate equal to the stored one
     * stays as it is, so a plate saved before the {@link ContactFormat} rule does not block changing the type.
     */
    public void replace(VehicleType vehicleType, String plate) {
        String acceptedPlate = acceptPlate(plate, this.plate);
        this.vehicleType = vehicleType;
        this.plate = acceptedPlate;
    }

    private static String acceptPlate(String plate, String stored) {
        return plate == null ? null : ContactFormat.acceptPlate(plate, stored);
    }

    private static String blankToNull(String plate) {
        if (plate == null) {
            return null;
        }
        String trimmed = plate.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    public UUID id() {
        return id;
    }

    public UUID userProfileId() {
        return userProfileId;
    }

    public VehicleType vehicleType() {
        return vehicleType;
    }

    public String plate() {
        return plate;
    }

    public Long version() {
        return version;
    }
}
