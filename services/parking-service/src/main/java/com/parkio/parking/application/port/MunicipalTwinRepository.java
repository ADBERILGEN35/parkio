package com.parkio.parking.application.port;

import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Reads the rows that describe a car park which another row describes too. */
public interface MunicipalTwinRepository {
    /** A row of İZELMAN's lists, a car park or a street with parking places, and İZUM's row of the same place. */
    record Twin(UUID id, boolean street, UUID servedId) {}

    /** The İZELMAN rows that the reviewed list pairs with an active İZUM car park inside the circle. */
    List<Twin> reviewedTwins(double lat, double lng, int radiusMeters);

    /**
     * İZUM's and İZELMAN's car parks inside the circle and the OpenStreetMap rows of it that lie within
     * {@code neighbourMeters} of one of them, the nearest first, as far as their sources are among
     * {@code publishedSourceKeys}. The payload is the id.
     */
    List<DiscoveryDuplicatePresentationPolicy.Candidate> cityCarParksWithNeighbours(
            double lat, double lng, int radiusMeters, double neighbourMeters, Set<String> publishedSourceKeys);
}
