package com.parkio.parking.application.port;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The claims of the last days, kept apart from the parking records they started: a person may delete those, and a
 * deleted record must not make room for another claim. Rows are cleaned up after two days, longer than the claim
 * limits look back and than any spot stays listed.
 */
public interface ParkingSpotClaimRepository {

    /** Stores the claim that started the parking record {@code recordId}. */
    void save(UUID recordId, UUID userId, UUID spotId, Instant claimedAt);

    /** When the user claimed spots after {@code after}, newest first, at most {@code limit} of them. */
    List<Instant> findClaimTimesNewestFirst(UUID userId, Instant after, int limit);

    /** Notes that the claim of the parking record {@code recordId} was taken back. */
    void markGivenBack(UUID recordId, Instant givenBackAt);

    boolean existsGivenBack(UUID spotId, UUID userId);
}
