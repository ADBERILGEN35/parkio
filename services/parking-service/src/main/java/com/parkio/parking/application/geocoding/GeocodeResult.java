package com.parkio.parking.application.geocoding;

import java.util.UUID;

/**
 * A single forward-geocoding candidate (free text → coordinates), shaped to match
 * the frontend's existing {@code GeocodeResult} contract exactly so the migration
 * behind the gateway is transparent to the SPA.
 *
 * <ul>
 *   <li>{@code id} — stable provider id, used for list keys.</li>
 *   <li>{@code displayName} — full human-readable address.</li>
 *   <li>{@code primary} — short label (place/street name or first address segment).</li>
 *   <li>{@code secondary} — e.g. "Konak, İzmir"; empty when unavailable.</li>
 *   <li>{@code province} — the province (il) the place lies in, e.g. "İzmir" for a result in Çeşme, whose
 *       secondary names only the town; {@code null} when the provider gives none. It may repeat the city in
 *       {@code secondary}.</li>
 *   <li>{@code facilityId} — the car park, when the candidate is one that Parkio lists; {@code null} for a
 *       place.</li>
 * </ul>
 */
public record GeocodeResult(
        String id,
        String displayName,
        String primary,
        String secondary,
        double lat,
        double lng,
        String province,
        UUID facilityId) {

    /** A place. */
    public GeocodeResult(String id, String displayName, String primary, String secondary, double lat, double lng,
                         String province) {
        this(id, displayName, primary, secondary, lat, lng, province, null);
    }

    /** A place without a province. */
    public GeocodeResult(String id, String displayName, String primary, String secondary, double lat, double lng) {
        this(id, displayName, primary, secondary, lat, lng, null);
    }
}
