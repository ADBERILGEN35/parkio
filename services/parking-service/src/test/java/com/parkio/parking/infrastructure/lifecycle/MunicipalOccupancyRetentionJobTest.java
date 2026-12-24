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
import com.parkio.parking.infrastructure.config.MunicipalSyncSchedulingConfig;
import com.parkio.parking.infrastructure.metrics.MunicipalOccupancyRetentionMetrics;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.task.TaskSchedulingAutoConfiguration;
import org.springframework.boot.convert.ApplicationConversionService;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * A retention run deletes in bounded batches and nothing else of its cost grows with the table: it does
 * not count the eligible snapshots first, which reads every snapshot older than the cutoff with two
 * probes each, and on first enablement with a backlog is one long read before the first delete.
 */
@ExtendWith(OutputCaptureExtension.class)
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
                Duration.ofMinutes(30),
                false,
                "unused",
                Duration.ofHours(36));

        Result result = job.runOnce();

        assertThat(result.executed()).isTrue();
        assertThat(result.deletedRows()).isEqualTo(1007);
        verify(snapshots, never()).countExpiredExcludingLatest(any());
        verify(snapshots, never()).count();
    }

    @Test
    void aRunThatStoppedWithRowsLeftSaysSoInOneWarning(CapturedOutput output) {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        UUID source = UUID.randomUUID();
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenReturn(
                new RetentionBatch(1000, new RetentionPosition(source, NOW.minus(Duration.ofDays(20)))));
        MunicipalOccupancyRetentionJob job = new MunicipalOccupancyRetentionJob(
                snapshots,
                Clock.fixed(NOW, ZoneOffset.UTC),
                mock(MunicipalOccupancyRetentionMetrics.class),
                true,
                false,
                Duration.ofDays(7),
                1000,
                Duration.ZERO,
                false,
                "unused",
                Duration.ofHours(36));

        job.scheduledCleanup();

        List<String> warnings = output.getAll().lines().filter(line -> line.contains("WARN")).toList();
        assertThat(warnings).singleElement().asString().contains(
                "municipal occupancy retention stopped with rows left trigger=cron",
                "deleted=1000 batches=1",
                "stoppedInSource=" + source);
        assertThat(output).doesNotContain("municipal occupancy retention done");
    }

    /** With a backlog the run takes up to its time limit, longer than the container may take to start. */
    @Test
    void theRunAtTheStartDoesNotHoldUpTheStart() {
        MunicipalOccupancySnapshotRepository snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        CompletableFuture<String> thread = new CompletableFuture<>();
        CountDownLatch started = new CountDownLatch(1);
        when(snapshots.deleteExpiredExcludingLatest(any(), anyInt(), any())).thenAnswer(call -> {
            thread.complete(Thread.currentThread().getName());
            started.await(10, TimeUnit.SECONDS);
            return new RetentionBatch(0, null);
        });
        new ApplicationContextRunner()
                .withInitializer(context -> context.getBeanFactory()
                        .setConversionService(ApplicationConversionService.getSharedInstance()))
                .withConfiguration(AutoConfigurations.of(TaskSchedulingAutoConfiguration.class))
                .withUserConfiguration(Scheduling.class, MunicipalSyncSchedulingConfig.class)
                .withBean(MunicipalOccupancySnapshotRepository.class, () -> snapshots)
                .withBean(Clock.class, () -> Clock.fixed(NOW, ZoneOffset.UTC))
                .withBean(MunicipalOccupancyRetentionMetrics.class,
                        () -> new MunicipalOccupancyRetentionMetrics(new SimpleMeterRegistry()))
                .withBean(MunicipalOccupancyRetentionJob.class)
                .withPropertyValues(
                        "parkio.lifecycle.municipal-occupancy-retention.enabled=true",
                        "parkio.lifecycle.municipal-occupancy-retention.run-on-startup=true",
                        "parkio.lifecycle.municipal-occupancy-retention.require-backup-gate=false")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(thread.get(10, TimeUnit.SECONDS)).startsWith("municipal-retention-");
                    started.countDown();
                });
    }

    @Configuration(proxyBeanMethods = false)
    @EnableScheduling
    static class Scheduling {
    }
}
