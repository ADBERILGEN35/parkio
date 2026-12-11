package com.parkio.parking.application.quality;

/**
 * Occupancy freshness of one live feed, classified from the latest snapshot per active facility
 * against that source's own aging/stale thresholds. One per configured occupancy source, so a stale
 * feed shows in the report whichever source it is.
 */
public record OccupancyQualitySection(
        String sourceKey,
        String sourceFamily,
        boolean enabled,
        boolean schedulerEnabled,
        long agingAfterSeconds,
        long staleAfterSeconds,
        long activeFacilities,
        long facilitiesWithOccupancy,
        CoverageMetric liveCoverage,
        CoverageMetric agingCoverage,
        CoverageMetric staleCoverage,
        CoverageMetric availabilityExposedCoverage) {}
