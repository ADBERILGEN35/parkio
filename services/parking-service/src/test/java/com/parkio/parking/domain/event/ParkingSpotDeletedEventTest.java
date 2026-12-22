package com.parkio.parking.domain.event;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ParkingSpotDeletedEventTest {

    /** A spot that a restore brought back is deleted again; a consumer's inbox must let that event through. */
    @Test
    void eachDeletionOfASpotIsAnEventOfItsOwn() {
        UUID spot = UUID.randomUUID();
        Instant first = Instant.parse("2026-12-22T00:00:00Z");

        ParkingSpotDeletedEvent event = ParkingSpotDeletedEvent.of(spot, UUID.randomUUID(), first);
        ParkingSpotDeletedEvent again = ParkingSpotDeletedEvent.of(spot, null, first.plusSeconds(60));

        assertThat(again.eventId()).isNotEqualTo(event.eventId());
        assertThat(event.aggregateId()).isEqualTo(spot);
        assertThat(event.aggregateType()).isEqualTo("ParkingSpot");
        assertThat(event.eventType()).isEqualTo("ParkingSpotDeleted");
    }
}
