package com.parkio.user.domain;

import java.util.Locale;
import java.util.Objects;
import java.util.UUID;

/**
 * A user's optional vehicle profile (1:1 with a {@link UserProfile}). Both the
 * type and plate are optional. The {@code plate} is private — it must never be
 * exposed in a public profile.
 */
public final class UserVehicleProfile {

    /** The stored plate's limit ({@code user_vehicle_profiles.plate VARCHAR(16)}), after normalisation. */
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
        this.plate = normalizePlate(plate);
        this.version = version;
    }

    /** Creates a vehicle profile (used by the PUT upsert when none exists yet). */
    public static UserVehicleProfile create(UUID userProfileId, VehicleType vehicleType, String plate) {
        return new UserVehicleProfile(UUID.randomUUID(), userProfileId, vehicleType, requireValidPlate(plate), null);
    }

    /** Replaces the vehicle details (PUT semantics — both fields are set as given). */
    public void replace(VehicleType vehicleType, String plate) {
        String validPlate = requireValidPlate(plate);
        this.vehicleType = vehicleType;
        this.plate = validPlate;
    }

    /**
     * The stored form of a plate: trimmed and upper-cased, {@code null} when blank. {@link Locale#ROOT}, so a
     * server running with a Turkish default locale does not turn "i" into a dotted capital I.
     */
    public static String normalizePlate(String plate) {
        if (plate == null) {
            return null;
        }
        String normalized = plate.trim().toUpperCase(Locale.ROOT);
        return normalized.isEmpty() ? null : normalized;
    }

    /** Upper-casing can lengthen a plate (a sharp s becomes "SS"), so the limit applies to the normalised form. */
    private static String requireValidPlate(String plate) {
        String normalized = normalizePlate(plate);
        if (normalized != null && normalized.length() > PLATE_MAX_LENGTH) {
            throw new IllegalArgumentException("plate must be at most " + PLATE_MAX_LENGTH + " characters");
        }
        return normalized;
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
