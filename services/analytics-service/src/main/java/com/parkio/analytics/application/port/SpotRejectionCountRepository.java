package com.parkio.analytics.application.port;

import java.time.Instant;
import java.util.UUID;

/** The spots already counted as rejected; kept without a retention. */
public interface SpotRejectionCountRepository {

    /** Records the spot as counted; false when it already was. */
    boolean claim(UUID parkingSpotId, Instant countedAt);
}
