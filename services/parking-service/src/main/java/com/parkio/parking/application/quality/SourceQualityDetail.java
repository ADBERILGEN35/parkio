package com.parkio.parking.application.quality;

import java.time.Instant;
import java.util.List;

/**
 * Single-source detail. OSM fills {@code osm}; a live occupancy feed fills {@code occupancy}, and
 * İZUM also {@code izum} (its earlier shape).
 */
public record SourceQualityDetail(
        String policyVersion,
        Instant generatedAt,
        SourceQualitySummary summary,
        OsmQualitySection osm,
        IzumQualitySection izum,
        int recentRunLimit,
        List<RecentSyncRunSummary> recentRuns,
        OccupancyQualitySection occupancy) {}
