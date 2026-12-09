package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalOccupancyRetentionService.Result;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionBatch;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionPosition;
import com.parkio.parking.infrastructure.metrics.MunicipalOccupancyRetentionMetrics;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/**
 * A retention run deletes in bounded batches and nothing else of its cost grows with the table: it does
 * not count the eligible snapshots first, which reads every snapshot older than the cutoff with two
 * probes each, and on first enablement with a backlog is one long read before the first delete.
 */
class MunicipalOccupancyRetentionJobTest {
    private static final Instant NOW = Instant.parse("2026-11-20T04:00:00Z");

    @Test
    void aRunDeletesInBatchesWithoutCountingTheEligibleSnapshotsFirst() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenReturn(
                new RetentionBatch(1000, new RetentionPosition(UUID.randomUUID(), NOW.minus(Duration.ofDays(20)))),
                new RetentionBatch(7, null));
        MunicipalOccupancyRetentionJob job = new MunicipalOccupancyRetentionJob(
                snapshots,
                Clock.fixed(NOW, ZoneOffset.UTC),
                mock(MunicipalOccupancyRetentionMetrics.class),
                true,
                false,
                Duration.ofDays(7),
                1000,
                500,
                false,
                "unused",
                Duration.ofHours(36));

        Result result = job.runOnce();

        assertThat(result.executed()).isTrue();
        assertThat(result.deletedRows()).isEqualTo(1007);
        verify(snapshots, never()).countExpiredExcludingLatest(any());
        verify(snapshots, never()).count();
    }
}
