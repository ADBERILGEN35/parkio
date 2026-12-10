package com.parkio.parking.domain.event;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.parking.domain.RejectionReasonCode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Locks the wire contract of the owner-facing rejection event (v1). */
class ParkingSpotRejectionAppliedEventContractTest {

    private static final Instant NOW = Instant.parse("2026-12-09T10:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper()
            .registerModule(new JavaTimeModule())
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);

    @Test
    void payloadHasExactlyTheOwnerFacingFields() {
        UUID eventId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        ParkingSpotRejectionAppliedEvent event = new ParkingSpotRejectionAppliedEvent(
                eventId, spotId, owner, ParkingSpotRejectionAppliedEvent.Source.MODERATOR,
                RejectionReasonCode.MANUAL_MODERATOR_REJECTION, NOW, false, true);

        JsonNode json = objectMapper.valueToTree(event);

        assertThat(event.eventType()).isEqualTo("ParkingSpotRejectionApplied");
        assertThat(event.aggregateType()).isEqualTo("ParkingSpot");
        assertThat(event.aggregateId()).isEqualTo(spotId);
        // No moderator id, no note, no free text: nothing but these fields goes out.
        List<String> fields = new ArrayList<>();
        json.fieldNames().forEachRemaining(fields::add);
        assertThat(fields).containsExactly(
                "eventId", "parkingSpotId", "ownerUserId", "source", "reasonCode", "occurredAt",
                "appliedAfterEnd", "wasPublished");
        assertThat(json.get("appliedAfterEnd").asBoolean()).isFalse();
        assertThat(json.get("wasPublished").asBoolean()).isTrue();
        assertThat(json.get("eventId").asText()).isEqualTo(eventId.toString());
        assertThat(json.get("parkingSpotId").asText()).isEqualTo(spotId.toString());
        assertThat(json.get("ownerUserId").asText()).isEqualTo(owner.toString());
        assertThat(json.get("source").asText()).isEqualTo("MODERATOR");
        assertThat(json.get("reasonCode").asText()).isEqualTo("MANUAL_MODERATOR_REJECTION");
        assertThat(json.get("occurredAt").asText()).isEqualTo("2026-12-09T10:00:00Z");
    }

    @Test
    void sourceIsAKindOfDeciderNeverAPerson() {
        assertThat(ParkingSpotRejectionAppliedEvent.Source.values())
                .extracting(Enum::name)
                .containsExactly("AI", "MODERATOR");
    }
}
