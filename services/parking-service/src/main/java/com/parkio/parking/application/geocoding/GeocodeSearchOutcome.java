package com.parkio.parking.application.geocoding;

import java.util.List;

/**
 * What a search produced. {@code degraded}: the provider was not asked or did not answer, so the results hold no
 * place, only the car parks whose names matched. It tells an empty list that means "nothing matched" from one that
 * does not, so a client can offer to try again.
 */
public record GeocodeSearchOutcome(List<GeocodeResult> results, boolean degraded) {

    public static GeocodeSearchOutcome answered(List<GeocodeResult> results) {
        return new GeocodeSearchOutcome(results, false);
    }

    public static GeocodeSearchOutcome unanswered() {
        return new GeocodeSearchOutcome(List.of(), true);
    }
}
