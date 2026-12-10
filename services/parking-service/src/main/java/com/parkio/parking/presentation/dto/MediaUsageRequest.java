package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.ParkingApplicationService;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/** media-service asks which of its photos a spot uses, at most 200 at a time. */
public record MediaUsageRequest(
        @NotNull @Size(max = ParkingApplicationService.MAX_MEDIA_USAGE_IDS) List<@NotNull UUID> mediaIds) {
}
