package com.parkio.user.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.user.application.SavedPlaceApplicationService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;

class SavedPlacesHomeMigrationRunnerTest {

    @Test
    void aFailedBatchStopsTheRunWithoutFailingTheStartAndIsCounted() {
        SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
        when(savedPlaces.backfillLegacyHomes(10))
                .thenReturn(10)
                .thenThrow(new DataIntegrityViolationException("synthetic batch failure"));
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        SavedPlacesHomeMigrationRunner runner = new SavedPlacesHomeMigrationRunner(savedPlaces, registry, true, 10);

        runner.run(null);

        verify(savedPlaces, times(2)).backfillLegacyHomes(10);
        assertThat(registry.get(SavedPlacesHomeMigrationRunner.FAILED_BATCHES).counter().count()).isEqualTo(1.0);
    }

    @Test
    void aCompleteRunCountsNoFailure() {
        SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
        when(savedPlaces.backfillLegacyHomes(10)).thenReturn(3).thenReturn(0);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        new SavedPlacesHomeMigrationRunner(savedPlaces, registry, true, 10).run(null);

        verify(savedPlaces, times(2)).backfillLegacyHomes(10);
        assertThat(registry.get(SavedPlacesHomeMigrationRunner.FAILED_BATCHES).counter().count()).isZero();
    }
}
