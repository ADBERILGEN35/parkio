package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotSearchLog;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** Persistence port for {@link ParkingSpotSearchLog} (append-only). */
public interface ParkingSpotSearchLogRepository {

    ParkingSpotSearchLog save(ParkingSpotSearchLog searchLog);

    /** The searches the user made after {@code since}, so a repeat of one is not logged again. */
    List<ParkingSpotSearchLog> findBySearcherSince(UUID searcherUserId, Instant since);
}
