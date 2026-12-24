package com.parkio.parking.presentation;

import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeNear;
import com.parkio.parking.application.geocoding.GeocodeSearchOutcome;
import com.parkio.parking.application.geocoding.GeocodingService;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.presentation.dto.GeocodeResultResponse;
import com.parkio.parking.presentation.dto.GeocodeSearchResponse;
import com.parkio.parking.presentation.openapi.StandardApiResponses;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import java.util.UUID;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Forward-geocoding API (address/place text → coordinates). Replaces the former
 * browser-direct Nominatim call: the SPA now reaches this through the authenticated
 * gateway route {@code /api/v1/geocoding/**}, so the provider stays server-side
 * (key/host hidden, usage policy honored, cached, rate-limited).
 *
 * <p>Like the rest of parking-service, the authenticated user id is read from the
 * gateway-injected {@code X-User-Id} header and required (fail closed). Query and
 * limit validation lives in {@link GeocodingService} and surfaces as HTTP 400; so does
 * the optional near point ({@code lat} + {@code lng}, both or neither, #811).
 * A provider outage degrades to a list marked {@code degraded} (HTTP 200) with the car parks that matched, or
 * none, never an error, so the typeahead can tell it from a search that matched nothing.
 */
@Tag(name = "Geocoding", description = "Forward geocoding (place text → coordinates)")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/geocoding")
public class GeocodingController {

    private static final String USER_ID_HEADER = "X-User-Id";
    static final String NEAR_LAT_DOC = "Latitude of the point to prefer, usually the visible map's centre "
            + "(-90 to 90). Give with lng or not at all. Places within about 50 km rank higher; places "
            + "elsewhere are still returned.";
    static final String NEAR_LNG_DOC = "Longitude of the point to prefer (-180 to 180). Give with lat or not at all.";

    private final GeocodingService geocodingService;

    public GeocodingController(GeocodingService geocodingService) {
        this.geocodingService = geocodingService;
    }

    @Operation(summary = "Search places by free text")
    @SecurityRequirement(name = "bearerAuth")
    @GetMapping("/search")
    public GeocodeSearchResponse search(
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId,
            @RequestParam("q") String query,
            @RequestParam(value = "limit", required = false) Integer limit,
            @Parameter(description = NEAR_LAT_DOC, schema = @Schema(type = "number", format = "double"))
            @RequestParam(value = "lat", required = false) String lat,
            @Parameter(description = NEAR_LNG_DOC, schema = @Schema(type = "number", format = "double"))
            @RequestParam(value = "lng", required = false) String lng) {
        GeocodeCaller caller = GeocodeCaller.signedIn(requireUserId(userId));
        // Parsed here rather than by Spring, so only plain decimals pass, as on the public search.
        GeocodeNear near = GeocodeNear.parse(lat, lng);
        GeocodeSearchOutcome outcome = geocodingService.search(query, limit, near, caller);
        return new GeocodeSearchResponse(
                outcome.results().stream().map(GeocodeResultResponse::from).toList(), outcome.degraded());
    }

    /** The gateway injects a verified id on authenticated routes; absence fails closed (401). */
    private static UUID requireUserId(String userId) {
        if (userId == null || userId.isBlank()) {
            throw new ParkingException(ParkingErrorCode.MISSING_USER_ID, "Authenticated user id is required.");
        }
        try {
            return UUID.fromString(userId);
        } catch (IllegalArgumentException ex) {
            throw new ParkingException(ParkingErrorCode.MISSING_USER_ID, "Authenticated user id is malformed.");
        }
    }
}
