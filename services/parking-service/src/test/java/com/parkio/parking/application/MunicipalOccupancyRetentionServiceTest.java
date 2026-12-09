package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionBatch;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionPosition;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionStatementTimedOutException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class MunicipalOccupancyRetentionServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");
    private static final RetentionPosition AFTER_FIRST = new RetentionPosition(
            UUID.fromString("00000000-0000-0000-0000-000000000001"), NOW.minus(Duration.ofDays(30)));
    private static final RetentionPosition AFTER_SECOND = new RetentionPosition(
            UUID.fromString("00000000-0000-0000-0000-000000000001"), NOW.minus(Duration.ofDays(29)));

    /** Each batch starts where the previous one stopped; the run ends when a batch says nothing is left. */
    @Test
    void eachBatchContinuesWhereThePreviousOneStopped() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Instant cutoff = NOW.minus(Duration.ofDays(7));
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), eq(null)))
                .thenReturn(new RetentionBatch(1000, AFTER_FIRST));
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), eq(AFTER_FIRST)))
                .thenReturn(new RetentionBatch(1000, AFTER_SECOND));
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), eq(AFTER_SECOND)))
                .thenReturn(new RetentionBatch(12, null));
        MunicipalOccupancyRetentionService service = new MunicipalOccupancyRetentionService(
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofDays(7), 1000, 10, false, () -> null, null);

        MunicipalOccupancyRetentionService.Result result = service.cleanup();

        assertThat(result.deletedRows()).isEqualTo(2012);
        assertThat(result.batches()).isEqualTo(3);
    }

    @Test
    void aBatchCutOffByTheStatementTimeoutEndsTheRunAsALoggedAndCountedFailure(CapturedOutput output) {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Instant cutoff = NOW.minus(Duration.ofDays(7));
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), any()))
                .thenReturn(new RetentionBatch(1000, AFTER_FIRST))
                .thenThrow(new RetentionStatementTimedOutException("timed out", null));
        AtomicInteger failures = new AtomicInteger();
        AtomicInteger timeouts = new AtomicInteger();
        MunicipalOccupancyRetentionService service = new MunicipalOccupancyRetentionService(
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofDays(7), 1000, 10, false, () -> null,
                new MunicipalOccupancyRetentionService.Metrics() {
                    @Override
                    public void recordSuccess(int deletedRows, long durationMs, Instant successAt) {}

                    @Override
                    public void recordFailure() {
                        failures.incrementAndGet();
                    }

                    @Override
                    public void recordSkipped(String reason) {}

                    @Override
                    public void recordBatchTimeout() {
                        timeouts.incrementAndGet();
                    }
                });

        assertThatThrownBy(service::cleanup).isInstanceOf(RetentionStatementTimedOutException.class);

        assertThat(timeouts.get()).isEqualTo(1);
        assertThat(failures.get()).isEqualTo(1);
        assertThat(output).contains("municipal_occupancy_retention_batch_timed_out batch=2 deletedBefore=1000");
    }

    @Test
    void backupGateBlocksDeletion() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        AtomicInteger failures = new AtomicInteger();
        AtomicInteger skipped = new AtomicInteger();
        MunicipalOccupancyRetentionService service = new MunicipalOccupancyRetentionService(
                snapshots,
                Clock.fixed(NOW, ZoneOffset.UTC),
                Duration.ofDays(7),
                1000,
                10,
                true,
                () -> "backup_complete_missing",
                new MunicipalOccupancyRetentionService.Metrics() {
                    @Override
                    public void recordSuccess(int deletedRows, long durationMs, Instant successAt) {}

                    @Override
                    public void recordFailure() {
                        failures.incrementAndGet();
                    }

                    @Override
                    public void recordSkipped(String reason) {
                        skipped.incrementAndGet();
                    }
                });

        MunicipalOccupancyRetentionService.Result result = service.cleanup();
        assertThat(result.executed()).isFalse();
        assertThat(result.skipped()).isTrue();
        assertThat(result.skipReason()).isEqualTo("backup_complete_missing");
        assertThat(skipped.get()).isEqualTo(1);
        verify(snapshots, never()).deleteExpiredExcludingLatest(any(), anyInt(), any());
    }

    @Test
    void cleanupIsIdempotentAcrossRuns() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Instant cutoff = NOW.minus(Duration.ofDays(7));
        when(snapshots.countExpiredExcludingLatest(eq(cutoff))).thenReturn(2L, 0L);
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), any()))
                .thenReturn(new RetentionBatch(2, null), new RetentionBatch(0, null));

        MunicipalOccupancyRetentionService service = new MunicipalOccupancyRetentionService(
                snapshots,
                Clock.fixed(NOW, ZoneOffset.UTC),
                Duration.ofDays(7),
                1000,
                10,
                false,
                () -> null,
                null);

        MunicipalOccupancyRetentionService.Result first = service.cleanup();
        MunicipalOccupancyRetentionService.Result second = service.cleanup();
        assertThat(first.deletedRows()).isEqualTo(2);
        assertThat(second.deletedRows()).isZero();
        verify(snapshots, times(2)).deleteExpiredExcludingLatest(eq(cutoff), eq(1000), any());
    }

    @Test
    void respectsMaxBatches() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Instant cutoff = NOW.minus(Duration.ofDays(7));
        when(snapshots.countExpiredExcludingLatest(eq(cutoff))).thenReturn(5000L);
        when(snapshots.deleteExpiredExcludingLatest(eq(cutoff), eq(1000), any()))
                .thenReturn(new RetentionBatch(1000, AFTER_FIRST));

        MunicipalOccupancyRetentionService service = new MunicipalOccupancyRetentionService(
                snapshots,
                Clock.fixed(NOW, ZoneOffset.UTC),
                Duration.ofDays(7),
                1000,
                3,
                false,
                () -> null,
                null);

        MunicipalOccupancyRetentionService.Result result = service.cleanup();
        assertThat(result.batches()).isEqualTo(3);
        assertThat(result.deletedRows()).isEqualTo(3000);
        verify(snapshots, times(3)).deleteExpiredExcludingLatest(eq(cutoff), eq(1000), any());
    }
}
