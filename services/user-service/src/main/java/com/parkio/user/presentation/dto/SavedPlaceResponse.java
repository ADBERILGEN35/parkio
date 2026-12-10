package com.parkio.user.presentation.dto;

import com.parkio.user.domain.place.PlaceDestinationSource;
import com.parkio.user.domain.place.PlaceIdentity;
import com.parkio.user.domain.place.SavedPlace;
import com.parkio.user.domain.place.SavedPlaceKind;
import java.time.Instant;
import java.util.UUID;

/**
 * A saved place. {@code label} is the place's own label, or for a HOME or WORK place without one the English word
 * "Home" or "Work", kept for installed clients; {@code labelIsDefault} is true in that case, and clients show their
 * own translated word instead.
 */
public record SavedPlaceResponse(
        UUID id,
        SavedPlaceKind kind,
        String label,
        double latitude,
        double longitude,
        PlaceDestinationSource source,
        PlaceIdentityResponse placeIdentity,
        String subtitle,
        Instant createdAt,
        Instant updatedAt,
        boolean labelIsDefault) {

    public static SavedPlaceResponse from(SavedPlace place) {
        return new SavedPlaceResponse(
                place.id(),
                place.kind(),
                place.displayLabel(),
                place.latitude(),
                place.longitude(),
                place.source(),
                place.placeIdentityOptional().map(PlaceIdentityResponse::from).orElse(null),
                place.subtitle(),
                place.createdAt(),
                place.updatedAt(),
                place.isDefaultLabel());
    }

    public record PlaceIdentityResponse(String provider, String providerPlaceId, String canonicalKey) {
        public static PlaceIdentityResponse from(PlaceIdentity identity) {
            return new PlaceIdentityResponse(
                    identity.provider(), identity.providerPlaceId(), identity.canonicalKey());
        }
    }
}
