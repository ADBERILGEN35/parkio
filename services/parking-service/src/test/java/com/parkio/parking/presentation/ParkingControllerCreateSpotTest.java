package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.infrastructure.idempotency.IdempotencyService;
import com.parkio.parking.infrastructure.metrics.CommunityClaimMetrics;
import com.parkio.parking.presentation.dto.CreateSpotRequest;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;

class ParkingControllerCreateSpotTest {

    /**
     * A record can expire between its lookup and the idempotent transaction. The create then runs
     * after all, and its photo is checked like that of any first request.
     */
    @Test
    void createWhoseRecordExpiredAfterItWasReadHasItsPhotoChecked() {
        ParkingApplicationService parking = mock(ParkingApplicationService.class);
        IdempotencyService idempotency = mock(IdempotencyService.class);
        when(idempotency.hasRecord(any(), any(), any())).thenReturn(true);
        when(idempotency.execute(any(), any(), any(), any(), any(), any(), any()))
                .thenAnswer(call -> call.<Supplier<?>>getArgument(6).get());
        when(parking.createSpot(any())).thenThrow(new ParkingException(ParkingErrorCode.MEDIA_NOT_READY));
        ParkingController controller = new ParkingController(
                parking, idempotency, new ObjectMapper(), mock(CommunityClaimMetrics.class));
        CreateSpotRequest request = new CreateSpotRequest(UUID.randomUUID(), 41.0, 29.0, null, null, false,
                Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, LegalStatus.LEGAL, Set.of());

        assertThatThrownBy(() -> controller.createSpot(UUID.randomUUID().toString(), "a-request-key", request))
                .isInstanceOf(ParkingException.class);

        verify(parking, never()).submitSpot(any(), any());
    }
}
