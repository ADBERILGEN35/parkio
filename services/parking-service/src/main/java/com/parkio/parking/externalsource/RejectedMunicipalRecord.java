package com.parkio.parking.externalsource;

import java.util.List;

/**
 * A record a feed sent that the adapter left out, named by its id ({@code null} when it has none it could read)
 * and the reasons, as the rejected-record log line names it.
 */
public record RejectedMunicipalRecord(String externalId, List<String> reasons) {
    public RejectedMunicipalRecord {
        reasons = reasons == null ? List.of() : List.copyOf(reasons);
    }
}
