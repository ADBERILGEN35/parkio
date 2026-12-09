package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalSyncRunRecoveryService;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.metrics.MunicipalSourceMetrics;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class MunicipalSyncStaleRunRecoveryStartupTest {
    private static final Instant PROCESS_START = Instant.parse("2026-12-01T08:00:00Z");

    @Mock MunicipalSourceSyncRunRepository runs;
    @Mock MunicipalSourceMetrics metrics;
    @Mock Clock clock;

    @Test
    void aRunLeftRunningByAnEarlierProcessIsRecoveredAtStartupHoweverRecent() {
        MunicipalSourceProperties properties = new MunicipalSourceProperties();
        properties.getSync().setStaleRunRecoveryEnabled(true);
        // The process starts, and its startup runners run 8 s later.
        when(clock.instant()).thenReturn(PROCESS_START, PROCESS_START.plusSeconds(8));
        MunicipalSyncRunRecoveryService recovery =
                new MunicipalSyncRunRecoveryService(runs, properties, metrics, clock);
        when(runs.recoverStaleRunning(any(), any())).thenReturn(List.of());

        new MunicipalSyncStaleRunRecoveryStartup(recovery, properties, clock).run(null);

        ArgumentCaptor<Instant> startedBefore = ArgumentCaptor.forClass(Instant.class);
        verify(runs).recoverStaleRunning(startedBefore.capture(), any());
        // A run that began 30 s before this process did has no owner left to finish it ...
        assertThat(startedBefore.getValue()).isAfter(PROCESS_START.minusSeconds(30));
        // ... and a run this process began while it was still starting keeps its owner.
        assertThat(startedBefore.getValue()).isBeforeOrEqualTo(PROCESS_START);
    }
}
