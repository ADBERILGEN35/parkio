package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotStatusHistory;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link ParkingSpotStatusHistory} (append-only). */
public interface ParkingSpotStatusHistoryRepository {

    ParkingSpotStatusHistory save(ParkingSpotStatusHistory history);

    /** The spot's most recent history row (latest {@code createdAt}, then id), if any. */
    Optional<ParkingSpotStatusHistory> findLatest(UUID spotId);

    /** Whether the spot has a history row with {@code reason}. */
    boolean existsBySpotIdAndReason(UUID spotId, String reason);
}
