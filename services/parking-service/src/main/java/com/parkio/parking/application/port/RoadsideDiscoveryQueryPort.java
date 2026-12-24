package com.parkio.parking.application.port;

import com.parkio.parking.externalsource.MunicipalDisplayNamePolicy;
import com.parkio.parking.externalsource.MunicipalHoursAndFeesPolicy;
import com.parkio.parking.externalsource.MunicipalListDatePolicy;
import com.parkio.parking.externalsource.MunicipalSourceFacts;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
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
            Instant contentAt,
            String openingHoursJson) {

        public String shownName() {
            return MunicipalDisplayNamePolicy.displayName(IzelmanSourceKeys.ROADSIDE, null, displayName, addressText);
        }

        public MunicipalSourceFacts facts() {
            return new MunicipalSourceFacts(
                    null, MunicipalListDatePolicy.listDate(IzelmanSourceKeys.ROADSIDE, contentAt),
                    MunicipalHoursAndFeesPolicy.ofStreet(openingHoursJson));
        }
    }

    long countNearby(double lat, double lng, int radiusMeters, Set<UUID> withheldIds);

    List<RoadsideSegment> nearby(double lat, double lng, int radiusMeters, int limit, Set<UUID> withheldIds);

    /** The street with this id, if the lists may show it. */
    Optional<RoadsideSegment> published(UUID id);
}
