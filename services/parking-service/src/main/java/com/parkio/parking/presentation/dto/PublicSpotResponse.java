package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.ParkingSpot;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Privacy-safe spot view for non-owner viewers (public detail and nearby search).
 * Deliberately omits {@code ownerUserId} and the internal moderation signals
 * ({@code confidenceScore}, {@code verificationCount}, {@code filledReportCount}).
 * Owners get the full {@link SpotResponse} via the {@code /my-spots} endpoints.
 *
 * <p>{@code rejection} is additive and only present when structured rejection metadata exists.
 *
 * <p>Also additive: {@code communityWarning} ({@code MAYBE_TAKEN} or {@code REPORTED_RISKY}) on a listed
 * spot with one negative report, else null; and, only for the driver who claimed the spot, in the claim
 * answer and in their spot detail while their parking record holds the spot, {@code parkingSessionId}
 * (that record) and {@code claimUndoableUntil} (until when ending that record re-opens the spot; null
 * when it cannot).
 *
 * <p>{@code viewerOwnsSpot}, additive: whether the signed-in user the answer is for owns the spot, so a
 * client needs no second request to find out; null when the answer is built without a user. It never
 * says who the owner is.
 *
 * <p>{@code endReason}, additive: {@code WITHDRAWN_BY_OWNER} on an {@code EXPIRED} spot its owner took back,
 * else null. Only the owner and moderators get an answer about such a spot.
 */
public record PublicSpotResponse(
        UUID id,
        UUID mediaId,
        double latitude,
        double longitude,
        String addressText,
        String description,
        boolean manualLocationEdited,
        List<String> suitableVehicleTypes,
        String parkingContext,
        String legalStatus,
        List<String> violationReasons,
        String status,
        Instant expiresAt,
        Instant createdAt,
        Instant updatedAt,
        SpotRejectionResponse rejection,
        String communityWarning,
        UUID parkingSessionId,
        Instant claimUndoableUntil,
        @Schema(description = "Whether the signed-in viewer owns this spot; null without a viewer. "
                + "Never says who the owner is.", nullable = true)
        Boolean viewerOwnsSpot,
        @Schema(description = "Why the spot ended before its time: WITHDRAWN_BY_OWNER on an EXPIRED spot its "
                + "owner took back; null for an open spot and for every other end.", nullable = true)
        String endReason) {

    public PublicSpotResponse(
            UUID id,
            UUID mediaId,
            double latitude,
            double longitude,
            String addressText,
            String description,
            boolean manualLocationEdited,
            List<String> suitableVehicleTypes,
            String parkingContext,
            String legalStatus,
            List<String> violationReasons,
            String status,
            Instant expiresAt,
            Instant createdAt,
            Instant updatedAt,
            SpotRejectionResponse rejection,
            String communityWarning,
            UUID parkingSessionId,
            Instant claimUndoableUntil) {
        this(id, mediaId, latitude, longitude, addressText, description, manualLocationEdited,
                suitableVehicleTypes, parkingContext, legalStatus, violationReasons, status,
                expiresAt, createdAt, updatedAt, rejection, communityWarning, parkingSessionId,
                claimUndoableUntil, null, null);
    }

    public PublicSpotResponse(
            UUID id,
            UUID mediaId,
            double latitude,
            double longitude,
            String addressText,
            String description,
            boolean manualLocationEdited,
            List<String> suitableVehicleTypes,
            String parkingContext,
            String legalStatus,
            List<String> violationReasons,
            String status,
            Instant expiresAt,
            Instant createdAt,
            Instant updatedAt,
            SpotRejectionResponse rejection) {
        this(id, mediaId, latitude, longitude, addressText, description, manualLocationEdited,
                suitableVehicleTypes, parkingContext, legalStatus, violationReasons, status,
                expiresAt, createdAt, updatedAt, rejection, null, null, null);
    }

    public PublicSpotResponse(
            UUID id,
            UUID mediaId,
            double latitude,
            double longitude,
            String addressText,
            String description,
            boolean manualLocationEdited,
            List<String> suitableVehicleTypes,
            String parkingContext,
            String legalStatus,
            List<String> violationReasons,
            String status,
            Instant expiresAt,
            Instant createdAt,
            Instant updatedAt) {
        this(id, mediaId, latitude, longitude, addressText, description, manualLocationEdited,
                suitableVehicleTypes, parkingContext, legalStatus, violationReasons, status,
                expiresAt, createdAt, updatedAt, null);
    }

    public static PublicSpotResponse from(ParkingSpot s) {
        return from(s, false);
    }

    /** {@code forModerator}: the viewer may moderate this spot and is told who rejected it. */
    public static PublicSpotResponse from(ParkingSpot s, boolean forModerator) {
        return from(new SpotView(s, null, null, null), forModerator);
    }

    public static PublicSpotResponse from(SpotView view) {
        return from(view, false);
    }

    /** {@code forModerator}: the viewer may moderate this spot and is told who rejected it. */
    public static PublicSpotResponse from(SpotView view, boolean forModerator) {
        return from(view, forModerator, null);
    }

    /**
     * {@code forModerator}: the viewer may moderate this spot and is told who rejected it.
     * {@code viewerUserId}: the signed-in user the answer is for, or null; sets {@code viewerOwnsSpot}.
     */
    public static PublicSpotResponse from(SpotView view, boolean forModerator, UUID viewerUserId) {
        ParkingSpot s = view.spot();
        SpotRejectionResponse rejection = SpotRejectionResponse.from(s.rejection(), forModerator);
        return new PublicSpotResponse(
                s.id(), s.mediaId(), s.latitude(), s.longitude(), s.addressText(), s.description(),
                s.manualLocationEdited(), s.suitableVehicleTypes().stream().map(Enum::name).toList(),
                s.parkingContext().name(), s.legalStatus().name(),
                s.violationReasons().stream().map(Enum::name).toList(),
                s.status().name(), s.expiresAt(), s.createdAt(), s.updatedAt(), rejection,
                view.communityWarning() == null ? null : view.communityWarning().name(),
                view.parkingSessionId(), view.claimUndoableUntil(),
                viewerUserId == null ? null : s.isOwnedBy(viewerUserId),
                s.endReason() == null ? null : s.endReason().name());
    }
}
