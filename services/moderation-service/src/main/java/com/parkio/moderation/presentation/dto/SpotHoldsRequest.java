package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.port.SpotHolds;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/** parking-service asks which of its ended spots moderation still needs, at most 200 at a time. */
public record SpotHoldsRequest(
        @NotNull @Size(max = SpotHolds.MAX_IDS_PER_QUESTION) List<@NotNull @Valid Spot> spots) {

    /** {@code mediaId} is the photo the spot references, absent or null when it has none. */
    public record Spot(@NotNull UUID spotId, UUID mediaId) {
    }
}
