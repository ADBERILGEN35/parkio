package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.ParkingApplicationService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ParkingExpiryJobTest {

    private static final Duration MAX_RUN = Duration.ofMinutes(10);

    @Test
    void delegatesConfiguredBatchSizeToApplicationService() {
        ParkingApplicationService parking = mock(ParkingApplicationService.class);
        ParkingExpiryJob job = new ParkingExpiryJob(parking, new SimpleMeterRegistry(), 25, MAX_RUN);

        job.expireElapsedSpots();

        verify(parking).expireElapsedSpots(25);
    }

    @Test
    void countsExpiredSpotsOnTheJobCounter() {
        ParkingApplicationService parking = mock(ParkingApplicationService.class);
        when(parking.expireElapsedSpots(25)).thenReturn(3).thenReturn(0);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ParkingExpiryJob job = new ParkingExpiryJob(parking, registry, 25, MAX_RUN);

        job.expireElapsedSpots();
        job.expireElapsedSpots();

        assertThat(registry.counter("parkio.parking.expiry.job.expired.count").count()).isEqualTo(3.0);
    }

    @Test
    void oneRunExpiresEverySpotThatWaits() {
        AtomicInteger waiting = new AtomicInteger(250);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();

        new ParkingExpiryJob(parkingWith(waiting, 0), registry, 100, MAX_RUN).expireElapsedSpots();

        assertThat(waiting).as("ended spots still open after one run").hasValue(0);
        assertThat(registry.counter("parkio.parking.expiry.job.expired.count").count()).isEqualTo(250.0);
    }

    /** It ended first, so it is a candidate of every batch and none of them expires as many spots as it holds. */
    @Test
    void aSpotThatCannotBeExpiredDoesNotHoldUpTheOthers() {
        AtomicInteger waiting = new AtomicInteger(250);

        new ParkingExpiryJob(parkingWith(waiting, 1), new SimpleMeterRegistry(), 100, MAX_RUN).expireElapsedSpots();

        assertThat(waiting).as("ended spots still open after one run").hasValue(0);
    }

    /** The job shares its threads with others: past the limit the rest waits for the next run. */
    @Test
    void aRunEndsAtItsTimeLimit() {
        AtomicInteger waiting = new AtomicInteger(250);

        new ParkingExpiryJob(parkingWith(waiting, 0), new SimpleMeterRegistry(), 100, Duration.ZERO)
                .expireElapsedSpots();

        assertThat(waiting).as("ended spots still open after one run").hasValue(150);
    }

    /** {@code broken} spots are in every batch and never expire; {@code waiting} ones expire with their batch. */
    private static ParkingApplicationService parkingWith(AtomicInteger waiting, int broken) {
        ParkingApplicationService parking = mock(ParkingApplicationService.class);
        when(parking.expireElapsedSpots(anyInt())).thenAnswer(call -> {
            int batchSize = call.getArgument(0);
            int expired = Math.min(batchSize - broken, waiting.get());
            waiting.addAndGet(-expired);
            return expired;
        });
        return parking;
    }
}
