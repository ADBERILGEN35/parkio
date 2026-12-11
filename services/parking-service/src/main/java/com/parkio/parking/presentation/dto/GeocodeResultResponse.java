package com.parkio.parking.presentation.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.parkio.parking.application.geocoding.GeocodeResult;

/**
 * Wire shape for a single geocoding candidate. Field names and types match the
 * frontend's existing {@code GeocodeResult} contract; {@code province} is an addition that released clients
 * ignore, and it is left out of the answer when the provider gave none.
 */
public record GeocodeResultResponse(
        String id,
        String displayName,
        String primary,
        String secondary,
        double lat,
        double lng,
        @JsonInclude(JsonInclude.Include.NON_NULL) String province) {

    /** A candidate without a province. */
    public GeocodeResultResponse(String id, String displayName, String primary, String secondary, double lat,
            double lng) {
        this(id, displayName, primary, secondary, lat, lng, null);
    }

    public static GeocodeResultResponse from(GeocodeResult result) {
        return new GeocodeResultResponse(
                result.id(),
                result.displayName(),
                result.primary(),
                result.secondary(),
                result.lat(),
                result.lng(),
                result.province());
    }
}
