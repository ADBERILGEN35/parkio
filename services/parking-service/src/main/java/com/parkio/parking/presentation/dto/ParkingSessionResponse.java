package com.parkio.parking.presentation.dto;

import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionStatus;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.UUID;

/** Public parking-session representation; ownership and persistence internals are excluded. */
@Schema(name = "ParkingSessionResponse")
public record ParkingSessionResponse(
        @Schema(description = "Parking session identifier", format = "uuid",
                requiredMode = Schema.RequiredMode.REQUIRED)
        UUID id,
        @Schema(description = "Current lifecycle state",
                allowableValues = {"ACTIVE", "COMPLETED", "CANCELLED"},
                requiredMode = Schema.RequiredMode.REQUIRED)
        String status,
        @Schema(description = "How the parking location was selected",
                allowableValues = {"MANUAL", "FACILITY", "CURB", "COMMUNITY", "AUTO"},
                requiredMode = Schema.RequiredMode.REQUIRED)
        String parkingSource,
        @Schema(description = "Server-controlled session start time", type = "string",
                format = "date-time", requiredMode = Schema.RequiredMode.REQUIRED)
        Instant startedAt,
        @Schema(description = "Server-controlled terminal time; null while ACTIVE", type = "string",
                format = "date-time", nullable = true, requiredMode = Schema.RequiredMode.REQUIRED)
        Instant endedAt,
        @Schema(description = "Parked vehicle latitude", minimum = "-90", maximum = "90",
                requiredMode = Schema.RequiredMode.REQUIRED)
        double latitude,
        @Schema(description = "Parked vehicle longitude", minimum = "-180", maximum = "180",
                requiredMode = Schema.RequiredMode.REQUIRED)
        double longitude,
        @Schema(description = "Estimated fee normalized to exactly two fractional digits",
                type = "string", pattern = "^\\d{1,10}\\.\\d{2}$", example = "125.50",
                nullable = true, requiredMode = Schema.RequiredMode.REQUIRED)
        String estimatedFee,
        @Schema(description = "Last time the user confirmed they are still parked; "
                + "defaults to startedAt for a new ACTIVE session",
                type = "string", format = "date-time", nullable = true,
                requiredMode = Schema.RequiredMode.REQUIRED)
        Instant lastConfirmedAt,
        @Schema(description = "How the session reached a terminal COMPLETED state; "
                + "null while ACTIVE; CANCELLED is always MANUAL",
                allowableValues = {"MANUAL", "AUTO"},
                nullable = true, requiredMode = Schema.RequiredMode.REQUIRED)
        String completionType,
        @Schema(description = "The community spot this record was started by claiming; null otherwise",
                format = "uuid", nullable = true)
        UUID spotId,
        @Schema(description = "While ACTIVE: until when (exclusive) cancelling this record takes the claim "
                + "back and re-opens the spot, if the spot's lifetime has not ended; a past instant means "
                + "the window has closed; null when it cannot", type = "string", format = "date-time",
                nullable = true)
        Instant claimUndoableUntil,
        @Schema(description = "For a cancelled record of a claim: whether cancelling re-opened the spot; "
                + "null for any other record",
                allowableValues = {"SPOT_REOPENED", "SPOT_STAYS_TAKEN"}, nullable = true)
        String claimUndoResult) {

    public ParkingSessionResponse(UUID id, String status, String parkingSource, Instant startedAt,
                                  Instant endedAt, double latitude, double longitude, String estimatedFee,
                                  Instant lastConfirmedAt, String completionType) {
        this(id, status, parkingSource, startedAt, endedAt, latitude, longitude, estimatedFee,
                lastConfirmedAt, completionType, null, null, null);
    }

    public static ParkingSessionResponse from(ParkingSession session) {
        String claimUndoResult = null;
        if (session.getCommunitySpotId() != null && session.getStatus() == ParkingSessionStatus.CANCELLED) {
            claimUndoResult = session.getClaimUndoneAt() != null ? "SPOT_REOPENED" : "SPOT_STAYS_TAKEN";
        }
        return new ParkingSessionResponse(
                session.getId(),
                session.getStatus().name(),
                session.getParkingSource().name(),
                session.getStartedAt(),
                session.getEndedAt(),
                session.getLatitude(),
                session.getLongitude(),
                session.getEstimatedFee() == null
                        ? null
                        : session.getEstimatedFee().toPlainString(),
                session.getLastConfirmedAt(),
                session.getCompletionType() == null ? null : session.getCompletionType().name(),
                session.getCommunitySpotId(),
                session.isActive() ? session.getClaimUndoUntil() : null,
                claimUndoResult);
    }
}
