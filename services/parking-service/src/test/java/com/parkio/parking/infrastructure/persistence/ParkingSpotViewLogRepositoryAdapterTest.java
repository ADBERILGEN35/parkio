package com.parkio.parking.infrastructure.persistence;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.domain.ParkingSpotViewLog;
import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotViewLogEntity;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotViewLogJpaRepository;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ParkingSpotViewLogRepositoryAdapterTest {

    private static final Instant NOW = Instant.parse("2026-12-11T10:00:00Z");
    private static final UUID SPOT = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final UUID VIEWER = UUID.fromString("00000000-0000-4000-8000-000000000002");

    private final ParkingSpotViewLogJpaRepository jpa = mock(ParkingSpotViewLogJpaRepository.class);
    private final ParkingSpotViewLogRepositoryAdapter adapter = new ParkingSpotViewLogRepositoryAdapter(jpa);

    @Test
    void aFirstViewIsStored() {
        when(jpa.existsBySpotIdAndViewerUserIdAndCreatedAtAfter(SPOT, VIEWER, NOW.minusSeconds(300)))
                .thenReturn(false);

        adapter.save(ParkingSpotViewLog.record(SPOT, VIEWER, NOW));

        verify(jpa).save(any(ParkingSpotViewLogEntity.class));
    }

    @Test
    void aRepeatViewWithinFiveMinutesIsNotStoredAgain() {
        when(jpa.existsBySpotIdAndViewerUserIdAndCreatedAtAfter(SPOT, VIEWER, NOW.minusSeconds(300)))
                .thenReturn(true);

        adapter.save(ParkingSpotViewLog.record(SPOT, VIEWER, NOW));

        verify(jpa, never()).save(any(ParkingSpotViewLogEntity.class));
    }
}
