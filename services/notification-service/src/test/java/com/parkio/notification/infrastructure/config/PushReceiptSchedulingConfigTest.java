package com.parkio.notification.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.springframework.boot.task.ThreadPoolTaskSchedulerBuilder;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * Review of #987: the Expo push receipt scheduler does not hold up a shutdown. A receipt run cut short records
 * nothing, and the next start reads those receipts again (Expo keeps them for a day), so waiting for it gains nothing
 * and would add to the push delivery and Smart Return schedulers' waits within the stop grace period.
 */
class PushReceiptSchedulingConfigTest {

    @Test
    void aRunInFlightDoesNotHoldUpTheShutdown() throws Exception {
        ThreadPoolTaskScheduler scheduler =
                new PushReceiptSchedulingConfig().pushReceiptTaskScheduler(new ThreadPoolTaskSchedulerBuilder());
        scheduler.initialize();
        CountDownLatch running = new CountDownLatch(1);
        AtomicBoolean release = new AtomicBoolean();
        scheduler.execute(() -> {
            running.countDown();
            // A run that does not stop when it is interrupted: it ends when the test releases it.
            while (!release.get()) {
                try {
                    Thread.sleep(10);
                } catch (InterruptedException ignored) {
                    // keeps running
                }
            }
        });
        try {
            assertThat(running.await(5, TimeUnit.SECONDS)).isTrue();
            long started = System.nanoTime();

            scheduler.destroy();

            assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
        } finally {
            release.set(true);
        }
    }
}
