package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.ParkingSpot;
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
 * spot with one negative report, else null; and, only in the claim answer and for the driver who claimed
 * the spot, {@code parkingSessionId} (their parking record) and {@code claimUndoableUntil} (until when
 * cancelling that record re-opens the spot; null when it cannot).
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
        Instant claimUndoableUntil) {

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
        ParkingSpot s = view.spot();
        SpotRejectionResponse rejection = SpotRejectionResponse.from(s.rejection(), forModerator);
        return new PublicSpotResponse(
                s.id(), s.mediaId(), s.latitude(), s.longitude(), s.addressText(), s.description(),
                s.manualLocationEdited(), s.suitableVehicleTypes().stream().map(Enum::name).toList(),
                s.parkingContext().name(), s.legalStatus().name(),
                s.violationReasons().stream().map(Enum::name).toList(),
                s.status().name(), s.expiresAt(), s.createdAt(), s.updatedAt(), rejection,
                view.communityWarning() == null ? null : view.communityWarning().name(),
                view.parkingSessionId(), view.claimUndoableUntil());
    }
}
