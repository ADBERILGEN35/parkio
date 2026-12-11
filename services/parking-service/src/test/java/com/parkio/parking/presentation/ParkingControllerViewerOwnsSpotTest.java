package com.parkio.parking.presentation;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.infrastructure.idempotency.IdempotencyService;
import com.parkio.parking.infrastructure.metrics.CommunityClaimMetrics;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** The nearby list tells the searcher, spot by spot, whether they own it: no second request per spot. */
class ParkingControllerViewerOwnsSpotTest {

    private static final Instant NOW = Instant.parse("2026-07-21T09:00:00Z");

    @Test
    void nearbyListMarksTheSearchersOwnSpotsAndNoOtherSpot() throws Exception {
        UUID searcher = UUID.randomUUID();
        UUID someoneElse = UUID.randomUUID();
        ParkingSpot own = spot(searcher);
        ParkingSpot other = spot(someoneElse);
        ParkingApplicationService parking = mock(ParkingApplicationService.class);
        when(parking.searchNearby(any())).thenReturn(List.of(own, other));
        when(parking.publicView(any())).thenAnswer(call -> new SpotView(call.getArgument(0), null, null, null));
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new ParkingController(
                parking, mock(IdempotencyService.class), new ObjectMapper(), mock(CommunityClaimMetrics.class)))
                .build();

        mvc.perform(get("/api/v1/parking/spots/nearby")
                        .header("X-User-Id", searcher.toString())
                        .param("lat", "41.0082")
                        .param("lng", "28.9784"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value(own.id().toString()))
                .andExpect(jsonPath("$[0].viewerOwnsSpot").value(true))
                .andExpect(jsonPath("$[1].id").value(other.id().toString()))
                .andExpect(jsonPath("$[1].viewerOwnsSpot").value(false))
                .andExpect(jsonPath("$[0].ownerUserId").doesNotExist())
                .andExpect(jsonPath("$[1].ownerUserId").doesNotExist());
    }

    private static ParkingSpot spot(UUID owner) {
        return new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                NOW.plusSeconds(600), NOW, NOW, null, NOW, NOW.plusSeconds(86_400), 0, NOW, null, null);
    }
}
