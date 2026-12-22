package com.parkio.moderation.presentation;

import com.parkio.moderation.application.port.SpotHolds;
import com.parkio.moderation.presentation.dto.SpotHoldsRequest;
import com.parkio.moderation.presentation.dto.SpotHoldsResponse;
import io.swagger.v3.oas.annotations.Hidden;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Service-to-service moderation API. Not part of the public surface: the gateway only routes
 * {@code /api/v1/**}, and {@link com.parkio.moderation.infrastructure.web.GatewayAuthFilter} still requires
 * the shared {@code X-Gateway-Auth} secret on these paths.
 */
@Hidden
@RestController
@RequestMapping("/internal/moderation")
public class InternalModerationController {

    private final SpotHolds spotHolds;

    public InternalModerationController(SpotHolds spotHolds) {
        this.spotHolds = spotHolds;
    }

    /**
     * Which of the given spots have a waiting case, a decision that can still be appealed or an open appeal,
     * for the spot or one of its photos. parking-service asks before it deletes ended spots and keeps every
     * spot without a clear answer. At most 200 spots; more, a missing list or a missing spot id is a 400. A
     * spot moderation never heard of is not held.
     */
    @PostMapping("/spot-holds")
    public SpotHoldsResponse spotHolds(@Valid @RequestBody SpotHoldsRequest request) {
        return new SpotHoldsResponse(List.copyOf(spotHolds.heldSpots(request.spots().stream()
                .map(spot -> new SpotHolds.AskedSpot(spot.spotId(), spot.mediaId()))
                .toList())));
    }
}
