package com.parkio.moderation.presentation.dto;

import java.util.List;
import java.util.UUID;

/** The asked spots that moderation still needs. */
public record SpotHoldsResponse(List<UUID> held) {
}
