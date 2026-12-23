package com.parkio.aivalidation.domain;

/**
 * Risk signals the validator may detect. They flag risk for a person's review, except
 * {@link #NOT_A_PARKING_SPOT}: parking-service refuses a spot that still waits when it is reported
 * (owner decision D-B4).
 */
public enum AiRiskType {
    NO_PARKING_SIGN,
    GARAGE_ENTRANCE,
    BUS_STOP,
    PEDESTRIAN_CROSSING,
    FIRE_HYDRANT,
    SIDEWALK,
    TRAFFIC_FLOW_BLOCKING,
    PRIVATE_PROPERTY,
    LOW_IMAGE_QUALITY,
    NOT_A_PARKING_SPOT,
    UNKNOWN;

    /**
     * A "legal/placement" risk that should raise the result to at least WARNING.
     * {@code LOW_IMAGE_QUALITY} is a quality concern and {@code NOT_A_PARKING_SPOT}
     * is handled as a hard FAILED, so neither counts here.
     */
    public boolean isLegalRisk() {
        return switch (this) {
            case NO_PARKING_SIGN, GARAGE_ENTRANCE, BUS_STOP, PEDESTRIAN_CROSSING,
                 FIRE_HYDRANT, SIDEWALK, TRAFFIC_FLOW_BLOCKING, PRIVATE_PROPERTY -> true;
            case LOW_IMAGE_QUALITY, NOT_A_PARKING_SPOT, UNKNOWN -> false;
        };
    }
}
