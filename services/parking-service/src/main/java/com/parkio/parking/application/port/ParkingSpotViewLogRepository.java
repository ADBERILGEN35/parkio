package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotViewLog;

/**
 * Persistence port for {@link ParkingSpotViewLog} (append-only). A repeat view of the same spot by the
 * same viewer within a few minutes may be left unstored.
 */
public interface ParkingSpotViewLogRepository {

    ParkingSpotViewLog save(ParkingSpotViewLog viewLog);
}
