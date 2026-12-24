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
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class MunicipalOccupancyRetentionServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");
    private static final Duration MAX_RUN = Duration.ofMinutes(30);
    private static final UUID STOPPED_SOURCE = UUID.fromString("00000000-0000-0000-0000-000000000002");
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
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofDays(7), 1000, MAX_RUN, false, () -> null, null);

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
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofDays(7), 1000, MAX_RUN, false, () -> null,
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
                MAX_RUN,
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
                MAX_RUN,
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
    void aRunGoesOnUntilNothingIsLeft() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        AtomicInteger left = new AtomicInteger(700_000);
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenAnswer(call -> new RetentionBatch(
                1000, left.addAndGet(-1000) == 0 ? null : AFTER_FIRST));
        RecordedRuns runs = new RecordedRuns();

        MunicipalOccupancyRetentionService.Result result =
                service(snapshots, Clock.fixed(NOW, ZoneOffset.UTC), MAX_RUN, runs).cleanup();

        assertThat(left).as("expired readings left after one night").hasValue(0);
        assertThat(result.finished()).isTrue();
        assertThat(result.deletedRows()).isEqualTo(700_000);
        assertThat(runs.seen).containsExactly("success 700000");
    }

    /** The limit is looked at after each batch: with ten minutes a batch, the third one ends a run of 30 minutes. */
    @Test
    void aRunThatItsTimeLimitEndedWithRowsLeftIsNoSuccess() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        MovableClock clock = new MovableClock(NOW);
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenAnswer(call -> {
            clock.advance(Duration.ofMinutes(10));
            return new RetentionBatch(1000, new RetentionPosition(STOPPED_SOURCE, NOW.minus(Duration.ofDays(20))));
        });
        RecordedRuns runs = new RecordedRuns();

        MunicipalOccupancyRetentionService.Result result = service(snapshots, clock, MAX_RUN, runs).cleanup();

        assertThat(result.executed()).isTrue();
        assertThat(result.finished()).isFalse();
        assertThat(result.stoppedInSource()).isEqualTo(STOPPED_SOURCE);
        assertThat(result.batches()).isEqualTo(3);
        assertThat(result.deletedRows()).isEqualTo(3000);
        assertThat(runs.seen).containsExactly("stopped with rows left 3000 after PT30M");
        verify(snapshots, times(3)).deleteExpiredExcludingLatest(eq(NOW.minus(Duration.ofDays(7))), eq(1000), any());
    }

    /**
     * The second run starts behind the source in which the first one stopped, comes back to the first source
     * once the last one is done, whatever the limit says, and is a success once nothing is left there. The
     * third one starts at the first source again.
     */
    @Test
    void theRunAfterAStoppedOneStartsBehindItsSourceAndComesBackToTheSourcesInFront() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        MovableClock clock = new MovableClock(NOW);
        List<RetentionPosition> starts = new ArrayList<>();
        List<RetentionPosition> next = new ArrayList<>(Arrays.asList(
                new RetentionPosition(STOPPED_SOURCE, NOW.minus(Duration.ofDays(20))), null, null, null));
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenAnswer(call -> {
            starts.add(call.getArgument(2));
            clock.advance(MAX_RUN);
            return new RetentionBatch(5, next.remove(0));
        });
        RecordedRuns runs = new RecordedRuns();
        MunicipalOccupancyRetentionService service = service(snapshots, clock, MAX_RUN, runs);

        assertThat(service.cleanup().finished()).isFalse();
        Instant secondCutoff = clock.instant().minus(Duration.ofDays(7));
        assertThat(service.cleanup().finished()).isTrue();
        assertThat(service.cleanup().finished()).isTrue();

        assertThat(starts).containsExactly(
                null, new RetentionPosition(STOPPED_SOURCE, secondCutoff), null, null);
        assertThat(runs.seen).containsExactly("stopped with rows left 5 after PT30M", "success 10", "success 5");
    }

    @Test
    void aRunDeletesOneBatchHoweverShortItsTimeLimitIs() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any()))
                .thenReturn(new RetentionBatch(1000, AFTER_FIRST));

        MunicipalOccupancyRetentionService.Result result = service(
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ZERO, new RecordedRuns()).cleanup();

        assertThat(result.batches()).isEqualTo(1);
        assertThat(result.finished()).isFalse();
    }

    private static MunicipalOccupancyRetentionService service(
            MunicipalOccupancySnapshotRepository snapshots,
            Clock clock,
            Duration maxRun,
            MunicipalOccupancyRetentionService.Metrics metrics) {
        return new MunicipalOccupancyRetentionService(
                snapshots, clock, Duration.ofDays(7), 1000, maxRun, false, () -> null, metrics);
    }

    private static final class RecordedRuns implements MunicipalOccupancyRetentionService.Metrics {
        private final List<String> seen = new ArrayList<>();

        @Override
        public void recordSuccess(int deletedRows, long durationMs, Instant successAt) {
            seen.add("success " + deletedRows);
        }

        @Override
        public void recordFailure() {
            seen.add("failure");
        }

        @Override
        public void recordSkipped(String reason) {
            seen.add("skipped " + reason);
        }

        @Override
        public void recordStoppedWithRowsLeft(int deletedRows, long durationMs) {
            seen.add("stopped with rows left " + deletedRows + " after " + Duration.ofMillis(durationMs));
        }
    }

    private static final class MovableClock extends Clock {
        private Instant now;

        MovableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
