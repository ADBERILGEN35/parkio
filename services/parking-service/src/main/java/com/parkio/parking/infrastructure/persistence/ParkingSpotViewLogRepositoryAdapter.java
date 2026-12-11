package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.ParkingSpotViewLogRepository;
import com.parkio.parking.domain.ParkingSpotViewLog;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotViewLogJpaRepository;
import com.parkio.parking.infrastructure.persistence.mapper.ParkingPersistenceMapper;
import java.time.Duration;
import org.springframework.stereotype.Component;

/**
 * Adapts the {@link ParkingSpotViewLogRepository} port to Spring Data JPA. A view of a spot its viewer
 * already viewed within {@link #REPEAT_VIEW_WINDOW} is not stored again: the detail screen reloads the
 * spot every 30 seconds while it is open, which wrote a row per reload. Search logs skip repeats in the
 * same window.
 */
@Component
public class ParkingSpotViewLogRepositoryAdapter implements ParkingSpotViewLogRepository {

    static final Duration REPEAT_VIEW_WINDOW = Duration.ofMinutes(5);

    private final ParkingSpotViewLogJpaRepository jpa;

    public ParkingSpotViewLogRepositoryAdapter(ParkingSpotViewLogJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public ParkingSpotViewLog save(ParkingSpotViewLog viewLog) {
        if (!jpa.existsBySpotIdAndViewerUserIdAndCreatedAtAfter(
                viewLog.spotId(), viewLog.viewerUserId(), viewLog.createdAt().minus(REPEAT_VIEW_WINDOW))) {
            jpa.save(ParkingPersistenceMapper.toEntity(viewLog));
        }
        return viewLog;
    }
}
