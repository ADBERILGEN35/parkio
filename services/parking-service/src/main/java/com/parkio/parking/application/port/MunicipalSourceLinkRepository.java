package com.parkio.parking.application.port;

import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import java.time.Instant;
import java.util.Collection;
import java.util.UUID;

public interface MunicipalSourceLinkRepository {
    UUID upsert(UUID facilityId, UUID sourceId, NormalizedMunicipalFacility facility, Instant seenAt);

    /** What {@link #upsert} writes to the links of records that have one, in one statement. */
    void updateAll(UUID sourceId, Collection<NormalizedMunicipalFacility> facilities, Instant seenAt);
}
