package com.parkio.parking.presentation.dto;

import java.util.List;
import java.util.UUID;

/** The asked photo ids that a spot uses (any spot whose review did not fail). */
public record MediaUsageResponse(List<UUID> inUse) {
}
