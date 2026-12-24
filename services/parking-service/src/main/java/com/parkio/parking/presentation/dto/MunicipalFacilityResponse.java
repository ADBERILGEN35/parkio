package com.parkio.parking.presentation.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.RegistryPublicationService;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@JsonInclude(JsonInclude.Include.ALWAYS)
public record MunicipalFacilityResponse(
        UUID id,
        String displayName,
        String operatorName,
        MunicipalFacilityType facilityType,
        String addressText,
        double latitude,
        double longitude,
        Integer capacityTotal,
        Integer availableSpaces,
        /** Optional; published only with live/aging occupancy (never invented). */
        Integer occupiedSpaces,
        MunicipalOccupancyFreshness freshness,
        String attribution,
        String sourceLabel,
        Instant lastUpdatedAt,
        List<String> contributingSourceKeys,
        Map<String, String> selectedFieldProvenanceSummary,
        /** Retained for JSON compatibility; DATA-WP-09 never publishes a value (always null). */
        String registryConfidenceOrReviewStatus,
        String availabilitySource,
        MunicipalOccupancyFreshness availabilityFreshness,
        Instant availabilityObservationTimestamp,
        /** Access restriction — shown before the user commits to a facility. */
        MunicipalAccessClassification accessClassification,
        /** The city's word on a reading that is not stale; null when it says nothing about now. */
        MunicipalOpenState openState,
        /** Day of the city's list the row was copied from; null for a source that is read live. */
        LocalDate sourceListDate,
        /** Hours and words about paying as the city gives them (MunicipalHoursAndFees), never an amount of money. */
        MunicipalOpeningHours openingHours,
        Boolean openAroundTheClock,
        Boolean paid,
        Integer firstFreeMinutes) {

    public static MunicipalFacilityResponse from(MunicipalFacilityQueryService.FacilityView view) {
        return from(view, RegistryPublicationService.Enrichment.hidden());
    }

    public static MunicipalFacilityResponse from(
            MunicipalFacilityQueryService.FacilityView view,
            RegistryPublicationService.Enrichment enrichment) {
        return from(view.id(), view, enrichment);
    }

    public static MunicipalFacilityResponse from(
            UUID id,
            MunicipalFacilityQueryService.FacilityView view,
            RegistryPublicationService.Enrichment enrichment) {
        boolean hasAvailability = view.availableSpaces() != null;
        return new MunicipalFacilityResponse(
                id,
                view.displayName(),
                view.operatorName(),
                view.facilityType(),
                view.addressText(),
                view.latitude(),
                view.longitude(),
                view.capacityTotal(),
                view.availableSpaces(),
                view.occupiedSpaces(),
                view.freshness(),
                view.attribution(),
                view.sourceLabel(),
                view.lastUpdatedAt(),
                enrichment.contributingSourceKeys(),
                enrichment.selectedFieldProvenanceSummary(),
                enrichment.registryConfidenceOrReviewStatus(),
                hasAvailability ? view.availabilitySource() : null,
                hasAvailability ? view.freshness() : null,
                hasAvailability ? view.lastUpdatedAt() : null,
                view.accessClassification() == null
                        ? MunicipalAccessClassification.UNKNOWN
                        : view.accessClassification(),
                view.facts().openState(),
                view.facts().listDate(),
                view.facts().hoursAndFees().openingHours(),
                view.facts().hoursAndFees().aroundTheClock(),
                view.facts().hoursAndFees().paid(),
                view.facts().hoursAndFees().firstFreeMinutes());
    }
}
