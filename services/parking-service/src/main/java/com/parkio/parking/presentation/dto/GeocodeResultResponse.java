package com.parkio.parking.presentation.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.parkio.parking.application.geocoding.GeocodeResult;
import java.util.UUID;

/**
 * Wire shape for a single geocoding candidate. Field names and types match the
 * frontend's existing {@code GeocodeResult} contract; {@code province}, {@code kind} and {@code facilityId} are
 * additions that released clients ignore. The first is left out of the answer when the provider gave none, the
 * others for a place: they mark a car park and lead to it.
 */
public record GeocodeResultResponse(
        String id,
        String displayName,
        String primary,
        String secondary,
        double lat,
        double lng,
        @JsonInclude(JsonInclude.Include.NON_NULL) String province,
        @JsonInclude(JsonInclude.Include.NON_NULL) String kind,
        @JsonInclude(JsonInclude.Include.NON_NULL) UUID facilityId) {

    /** The only {@code kind} so far: a car park that Parkio lists. */
    private static final String CAR_PARK = "CAR_PARK";

    /** A place without a province. */
    public GeocodeResultResponse(String id, String displayName, String primary, String secondary, double lat,
            double lng) {
        this(id, displayName, primary, secondary, lat, lng, null, null, null);
    }

    public static GeocodeResultResponse from(GeocodeResult result) {
        return new GeocodeResultResponse(
                result.id(),
                result.displayName(),
                result.primary(),
                result.secondary(),
                result.lat(),
                result.lng(),
                result.province(),
                result.facilityId() == null ? null : CAR_PARK,
                result.facilityId());
    }
}
