package com.parkio.parking.application.port;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Read-only published İZELMAN roadside segments for discovery surfaces. */
public interface RoadsideDiscoveryQueryPort {
    /** {@code contentAt} is the time of the city's list. Streets have no reading, and our import is none. */
    record RoadsideSegment(
            UUID id,
            String displayName,
            String addressText,
            double latitude,
            double longitude,
            Integer capacityTotal,
            Instant contentAt) {}

    long countNearby(double lat, double lng, int radiusMeters, Set<UUID> withheldIds);

    List<RoadsideSegment> nearby(double lat, double lng, int radiusMeters, int limit, Set<UUID> withheldIds);
}
