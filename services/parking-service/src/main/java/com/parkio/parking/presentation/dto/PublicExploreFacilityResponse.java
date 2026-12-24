package com.parkio.parking.presentation.dto;

import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;

/** Exact anonymous v1 allowlist. Adding a field requires explicit contract review. */
public record PublicExploreFacilityResponse(
        UUID id,
        String displayName,
        String operatorName,
        String facilityType,
        String addressText,
        double latitude,
        double longitude,
        Integer capacityTotal,
        Integer availableSpaces,
        MunicipalOccupancyFreshness availabilityFreshness,
        Instant dataUpdatedAt,
        String sourceLabel,
        String attribution,
        /** Access restriction — missing metadata stays UNKNOWN, never treated as public. */
        String accessClassification,
        /** The city's word on a reading that is not stale; null when it says nothing about now. */
        MunicipalOpenState openState,
        /** Day of the city's list the row was copied from; null for a source that is read live. */
        LocalDate sourceListDate,
        /** Hours and words about paying as the city gives them (MunicipalHoursAndFees), never an amount of money. */
        MunicipalOpeningHours openingHours,
        Boolean openAroundTheClock,
        Boolean paid,
        Integer firstFreeMinutes) {}
