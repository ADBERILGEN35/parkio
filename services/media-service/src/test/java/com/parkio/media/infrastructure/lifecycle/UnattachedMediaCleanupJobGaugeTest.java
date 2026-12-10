package com.parkio.media.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;

/**
 * The dry-run number the owner reads before switching dry run off: a run without a clear answer from
 * parking-service never turns it into 0, and the rows it skipped show in their own gauge.
 */
class UnattachedMediaCleanupJobGaugeTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");

    private final UnattachedMediaStore store = mock(UnattachedMediaStore.class);
    private final SpotMediaUsage usage = mock(SpotMediaUsage.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final UnattachedMediaCleanupJob job = new UnattachedMediaCleanupJob(store, usage,
            mock(MediaOwnerFence.class), mock(MediaStoragePort.class), new NoOpTransactionManager(),
            Clock.fixed(NOW, ZoneOffset.UTC), meters, true, true, Duration.ofDays(3), Duration.ofHours(24), 100, 50);

    @Test
    void aRunWithoutAnAnswerKeepsTheLastNumberAndCountsTheSkippedRows() {
        List<UnattachedMediaStore.Candidate> three = List.of(candidate(), candidate(), candidate());
        when(store.candidates(any(), any(), anyInt())).thenReturn(three);
        when(store.candidates(any(), any(UnattachedMediaStore.Candidate.class), anyInt())).thenReturn(List.of());
        when(usage.inUse(any())).thenReturn(Set.of(three.get(0).mediaId()));

        job.runOnce();
        assertThat(gauge("parkio.media.unattached_cleanup.dry_run_candidates")).isEqualTo(2.0);
        assertThat(gauge("parkio.media.unattached_cleanup.usage_unknown")).isZero();

        when(usage.inUse(any())).thenThrow(new SpotMediaUsage.UsageUnknownException("unreachable"));
        job.runOnce();

        assertThat(gauge("parkio.media.unattached_cleanup.dry_run_candidates")).isEqualTo(2.0);
        assertThat(gauge("parkio.media.unattached_cleanup.usage_unknown")).isEqualTo(3.0);
    }

    private double gauge(String name) {
        return meters.get(name).gauge().value();
    }

    private static UnattachedMediaStore.Candidate candidate() {
        return new UnattachedMediaStore.Candidate(UUID.randomUUID(), UUID.randomUUID(), NOW.minus(Duration.ofDays(5)));
    }

    private static final class NoOpTransactionManager extends AbstractPlatformTransactionManager {
        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
        }
    }
}
