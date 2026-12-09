package com.parkio.parking.application.geocoding;

import java.util.List;

/**
 * What a search produced. {@code degraded} tells an empty list that means "nothing matched" from one
 * that means the provider was not asked or did not answer, so a client can offer to try again.
 */
public record GeocodeSearchOutcome(List<GeocodeResult> results, boolean degraded) {

    public static GeocodeSearchOutcome answered(List<GeocodeResult> results) {
        return new GeocodeSearchOutcome(results, false);
    }

    public static GeocodeSearchOutcome unanswered() {
        return new GeocodeSearchOutcome(List.of(), true);
    }
}
