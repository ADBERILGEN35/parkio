package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.UnexpiredSpots;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Periodically expires elapsed parking spots in bounded, lock-safe batches. A run goes on batch after batch
 * for at most {@code max-run}, so that more spots than one batch can end in a minute.
 */
@Component
@ConditionalOnProperty(
        name = "parkio.lifecycle.parking-expiry.enabled",
        havingValue = "true",
        matchIfMissing = true)
public class ParkingExpiryJob {

    private final ParkingApplicationService parking;
    private final int batchSize;
    private final Duration maxRun;
    private final Counter expiredCounter;
    private final UnexpiredSpots unexpired = new UnexpiredSpots();

    public ParkingExpiryJob(
            ParkingApplicationService parking,
            MeterRegistry meterRegistry,
            @Value("${parkio.lifecycle.parking-expiry.batch-size:100}") int batchSize,
            @Value("${parkio.lifecycle.parking-expiry.max-run:PT30S}") Duration maxRun) {
        this.parking = parking;
        this.batchSize = batchSize;
        this.maxRun = maxRun;
        this.expiredCounter = Counter.builder("parkio.parking.expiry.job.expired.count")
                .description("Parking spots transitioned to EXPIRED by the expiry job")
                .register(meterRegistry);
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.parking-expiry.fixed-delay-ms:60000}")
    public void expireElapsedSpots() {
        long started = System.nanoTime();
        unexpired.startRun();
        int expired;
        do {
            expired = parking.expireElapsedSpots(batchSize, unexpired);
            if (expired > 0) {
                expiredCounter.increment(expired);
            }
            // Not "while a batch was full": a spot that cannot be expired is in every batch and leaves each one short.
        } while (expired > 0 && System.nanoTime() - started < maxRun.toNanos());
    }
}
