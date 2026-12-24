package com.parkio.parking.presentation;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.RegistryPublicationService;
import com.parkio.parking.presentation.dto.MunicipalFacilityResponse;
import com.parkio.platform.api.ApiError;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.headers.Header;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/parking/facilities")
public class MunicipalFacilityController {
    static final int DEFAULT_RADIUS_METERS = 1000;
    /** Authenticated nearby default — dense OSM/İZELMAN viewports exceed the old 20 cap. */
    static final int DEFAULT_NEARBY_LIMIT = 100;
    static final int MAX_NEARBY_LIMIT = 100;
    private static final String ROADSIDE_HEADER_DESCRIPTION = "true exactly when "
            + "GET /api/v1/parking/roadside/nearby is published, else false. Set on every answer parking-service "
            + "gives on this path, refusals and failures included; the API gateway's own refusals come without it.";

    private final MunicipalFacilityQueryService service;
    private final RegistryPublicationService registryPublication;

    public MunicipalFacilityController(
            MunicipalFacilityQueryService service,
            RegistryPublicationService registryPublication) {
        this.service = service;
        this.registryPublication = registryPublication;
    }

    @Operation(
            summary = "List municipal parking facilities near a point",
            description = "Every answer carries the header " + RoadsidePublishedHeaderFilter.HEADER
                    + " (see the responses): true exactly when GET /api/v1/parking/roadside/nearby is "
                    + "published, else false.")
    @ApiResponses({
            @ApiResponse(responseCode = "200", description = "Facilities near the point",
                    headers = @Header(name = RoadsidePublishedHeaderFilter.HEADER,
                            description = ROADSIDE_HEADER_DESCRIPTION,
                            schema = @Schema(type = "string", allowableValues = {"true", "false"}))),
            @ApiResponse(responseCode = "400",
                    description = "Missing or mistyped coordinate (MALFORMED_REQUEST) or refused query "
                            + "(INVALID_REQUEST)",
                    headers = @Header(name = RoadsidePublishedHeaderFilter.HEADER,
                            description = ROADSIDE_HEADER_DESCRIPTION,
                            schema = @Schema(type = "string", allowableValues = {"true", "false"})),
                    content = @Content(schema = @Schema(implementation = ApiError.class))),
            @ApiResponse(responseCode = "401",
                    description = "Request did not come through the gateway (GATEWAY_AUTH_REQUIRED)",
                    headers = @Header(name = RoadsidePublishedHeaderFilter.HEADER,
                            description = ROADSIDE_HEADER_DESCRIPTION,
                            schema = @Schema(type = "string", allowableValues = {"true", "false"})),
                    content = @Content(schema = @Schema(implementation = ApiError.class))),
            @ApiResponse(responseCode = "500", description = "Unexpected server failure",
                    headers = @Header(name = RoadsidePublishedHeaderFilter.HEADER,
                            description = ROADSIDE_HEADER_DESCRIPTION,
                            schema = @Schema(type = "string", allowableValues = {"true", "false"})),
                    content = @Content(schema = @Schema(implementation = ApiError.class)))
    })
    @GetMapping("/nearby")
    public List<MunicipalFacilityResponse> nearby(
            @RequestParam double lat,
            @RequestParam double lng,
            @RequestParam(required = false) Integer radiusMeters,
            @RequestParam(required = false) Integer radius,
            @RequestParam(required = false) Integer limit) {
        int resolved = resolveRadiusMeters(radiusMeters, radius);
        int resolvedLimit = resolveNearbyLimit(limit);
        List<MunicipalFacilityQueryService.FacilityView> views =
                service.nearby(lat, lng, resolved, resolvedLimit);
        Map<UUID, RegistryPublicationService.Enrichment> provenance = registryPublication.forFacilities(
                views.stream().map(MunicipalFacilityQueryService.FacilityView::id).toList());
        return views.stream()
                .map(view -> MunicipalFacilityResponse.from(view, provenance.getOrDefault(
                        view.id(), RegistryPublicationService.Enrichment.hidden())))
                .toList();
    }

    /**
     * A car park, or a street with parking places: every row of the lists has a detail. It answers under the id it
     * was asked for, also with the values of the row that replaced it: the apps find what they saved by that id.
     */
    @GetMapping("/{id}")
    public ResponseEntity<MunicipalFacilityResponse> byId(@PathVariable UUID id) {
        return service.findById(id).map(view -> MunicipalFacilityResponse.from(
                        id, view, registryPublication.forFacility(view.id())))
                .or(() -> service.findStreet(id).map(view -> MunicipalFacilityResponse.from(
                        view, registryPublication.forStreet())))
                .map(ResponseEntity::ok).orElseGet(() -> ResponseEntity.notFound().build());
    }

    /**
     * Canonical query parameter is {@code radiusMeters}. Legacy {@code radius} is accepted when
     * {@code radiusMeters} is absent. When both are present, {@code radiusMeters} wins.
     * Invalid values are left for {@link MunicipalFacilityQueryService} validation.
     */
    static int resolveRadiusMeters(Integer radiusMeters, Integer radius) {
        Integer chosen = radiusMeters != null ? radiusMeters : radius;
        if (chosen == null) {
            return DEFAULT_RADIUS_METERS;
        }
        return chosen;
    }

    /**
     * Default authenticated nearby limit is {@link #DEFAULT_NEARBY_LIMIT}. Values above
     * {@link #MAX_NEARBY_LIMIT} are clamped; non-positive values fall back to the default.
     * Anonymous Public Explore keeps its own hard cap ({@code MAX_LIMIT=6}) on a separate path.
     */
    static int resolveNearbyLimit(Integer limit) {
        if (limit == null || limit <= 0) {
            return DEFAULT_NEARBY_LIMIT;
        }
        return Math.min(limit, MAX_NEARBY_LIMIT);
    }
}
