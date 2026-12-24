package com.parkio.parking.application;

import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.IsparkOccupancyPublicationPolicy;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpenStatePolicy;
import com.parkio.parking.externalsource.MunicipalSourceFacts;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.MunicipalSourcePublicationPolicy;
import com.parkio.parking.externalsource.OccupancyFreshnessPolicy;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.externalsource.provider.ParkingProviderCatalog;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.metrics.DiscoveryDuplicatePresentationMetrics;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Map;
import java.util.HashMap;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

public class MunicipalFacilityQueryService {
    static final String IZUM_SOURCE_LABEL = ParkingProviderCatalog.IZUM_DISPLAY_NAME;
    static final String IZUM_ATTRIBUTION = ParkingProviderCatalog.IZUM_ATTRIBUTION;
    static final String ISPARK_SOURCE_LABEL = ParkingProviderCatalog.ISPARK_DISPLAY_NAME;
    static final String ISPARK_ATTRIBUTION = ParkingProviderCatalog.ISPARK_ATTRIBUTION;
    static final String OSM_SOURCE_LABEL = ParkingProviderCatalog.OSM_DISPLAY_NAME;
    static final String OSM_ATTRIBUTION = ParkingProviderCatalog.OSM_ATTRIBUTION;

    public record FacilityView(
            UUID id, String displayName, String operatorName, MunicipalFacilityType facilityType,
            String addressText, double latitude, double longitude, Integer capacityTotal,
            Integer availableSpaces, Integer occupiedSpaces, MunicipalOccupancyFreshness freshness,
            String attribution, String sourceLabel, Instant lastUpdatedAt,
            String availabilitySource,
            MunicipalAccessClassification accessClassification,
            MunicipalSourceFacts facts) {
        public FacilityView(
                UUID id, String displayName, String operatorName, MunicipalFacilityType facilityType,
                String addressText, double latitude, double longitude, Integer capacityTotal,
                Integer availableSpaces, Integer occupiedSpaces, MunicipalOccupancyFreshness freshness,
                String attribution, String sourceLabel, Instant lastUpdatedAt,
                String availabilitySource,
                MunicipalAccessClassification accessClassification) {
            this(id, displayName, operatorName, facilityType, addressText, latitude, longitude, capacityTotal,
                    availableSpaces, occupiedSpaces, freshness, attribution, sourceLabel, lastUpdatedAt,
                    availabilitySource, accessClassification, MunicipalSourceFacts.NONE);
        }
    }

    private final MunicipalFacilityRepository facilities;
    private final MunicipalOccupancySnapshotRepository snapshots;
    private final MunicipalTwins twins;
    private final RoadsideDiscoveryQueryPort roadside;
    private final MunicipalSourcePublicationPolicy publicationPolicy;
    private final MunicipalSourceProperties.Discovery discovery;
    private final DiscoveryDuplicatePresentationMetrics metrics;
    private final Clock clock;

    public MunicipalFacilityQueryService(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            MunicipalTwins twins,
            RoadsideDiscoveryQueryPort roadside,
            MunicipalSourceProperties municipalProperties,
            IzelmanProperties izelmanProperties,
            Clock clock) {
        this(facilities, snapshots, twins, roadside, municipalProperties, izelmanProperties, null, clock);
    }

    public MunicipalFacilityQueryService(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            MunicipalTwins twins,
            RoadsideDiscoveryQueryPort roadside,
            MunicipalSourceProperties municipalProperties,
            IzelmanProperties izelmanProperties,
            DiscoveryDuplicatePresentationMetrics metrics,
            Clock clock) {
        this.facilities = facilities;
        this.snapshots = snapshots;
        this.twins = twins;
        this.roadside = roadside;
        this.publicationPolicy = new MunicipalSourcePublicationPolicy(municipalProperties, izelmanProperties);
        this.discovery = municipalProperties.getDiscovery() == null
                ? new MunicipalSourceProperties.Discovery()
                : municipalProperties.getDiscovery();
        this.metrics = metrics;
        this.clock = clock;
    }

    public List<FacilityView> nearby(double lat, double lng, int radiusMeters, int limit) {
        validate(lat, lng, radiusMeters, limit);
        if (!discovery.isDuplicatePresentationEnabled()) {
            List<MunicipalFacilityRepository.Facility> rows =
                    facilities.nearby(lat, lng, radiusMeters, limit, publicationPolicy.publishableSourceKeys())
                            .stream()
                            .filter(this::isDiscoverable)
                            .toList();
            OccupancyLookup occupancy = prefetchOccupancy(rows);
            return rows.stream().map(f -> project(f, occupancy)).toList();
        }

        int fetchLimit = DiscoveryDuplicatePresentationPolicy.boundedFetchLimit(
                limit, discovery.getOverfetchFactor(), discovery.getOverfetchAbsoluteMax());
        List<MunicipalFacilityRepository.Facility> rows =
                facilities.nearby(lat, lng, radiusMeters, fetchLimit, publicationPolicy.publishableSourceKeys());

        List<MunicipalFacilityRepository.Facility> discoverable = new ArrayList<>();
        for (MunicipalFacilityRepository.Facility facility : rows) {
            if (isDiscoverable(facility)) {
                discoverable.add(facility);
            }
        }
        OccupancyLookup occupancy = prefetchOccupancy(discoverable);
        List<DiscoveryDuplicatePresentationPolicy.Candidate> candidates = new ArrayList<>();
        for (MunicipalFacilityRepository.Facility facility : discoverable) {
            FacilityView view = project(facility, occupancy);
            DiscoveryDuplicatePresentationPolicy.Family family =
                    DiscoveryDuplicatePresentationPolicy.familyOf(
                            linkedKeys(facility), facility.primarySourceKey());
            candidates.add(new DiscoveryDuplicatePresentationPolicy.Candidate(
                    facility.id(),
                    family,
                    facility.displayName(),
                    facility.operatorName(),
                    facility.addressText(),
                    facility.latitude(),
                    facility.longitude(),
                    facility.capacityTotal(),
                    facility.facilityType(),
                    view.accessClassification(),
                    view.freshness(),
                    view));
        }

        DiscoveryDuplicatePresentationPolicy.ApplyResult<FacilityView> applied = twins.rule().apply(
                candidates,
                twins.reviewed(lat, lng, radiusMeters, publicationPolicy.publishableSourceKeys()).facilities(),
                limit);
        if (metrics != null) {
            metrics.record(applied);
        }
        return applied.kept();
    }

    /**
     * The detail of a car park. Whoever saved a row of İZELMAN's lists gets İZUM's row of the same car park, with its
     * live places and its own id, where the lists show that one instead.
     */
    public Optional<FacilityView> findById(UUID id) {
        return facilities.findById(id).filter(this::isDiscoverable)
                .map(found -> servedInsteadOf(found).orElse(found))
                .map(f -> project(f, prefetchOccupancy(List.of(f))));
    }

    private Optional<MunicipalFacilityRepository.Facility> servedInsteadOf(
            MunicipalFacilityRepository.Facility found) {
        if (linkedKeys(found).stream().noneMatch(MunicipalSourceIdentity::isIzelmanFacilityInventory)) {
            return Optional.empty();
        }
        return twins.servedInsteadOf(found.id(), publicationPolicy.publishableSourceKeys())
                .flatMap(facilities::findById).filter(this::isDiscoverable);
    }

    /** The detail of a street with parking places: the lists show streets, so their ids must lead somewhere. */
    public Optional<FacilityView> findStreet(UUID id) {
        if (!publicationPolicy.isSourceLinkPublishable(IzelmanSourceKeys.ROADSIDE)) {
            return Optional.empty();
        }
        return roadside.published(id).map(street -> new FacilityView(
                street.id(),
                street.shownName(),
                PublicExploreQueryService.IZELMAN_ROADSIDE_OPERATOR,
                MunicipalFacilityType.ON_STREET,
                street.addressText(),
                street.latitude(),
                street.longitude(),
                street.capacityTotal(),
                null,
                null,
                MunicipalOccupancyFreshness.UNAVAILABLE,
                PublicExploreQueryService.IZELMAN_ROADSIDE_ATTRIBUTION,
                PublicExploreQueryService.IZELMAN_ROADSIDE_SOURCE_LABEL,
                null,
                null,
                MunicipalAccessClassification.UNKNOWN,
                street.facts()));
    }

    private FacilityView project(MunicipalFacilityRepository.Facility facility, OccupancyLookup occupancy) {
        Set<String> linked = linkedKeys(facility);
        var snapshot = occupancySnapshot(facility, linked, occupancy);
        MunicipalOccupancyFreshness freshness = MunicipalOccupancyFreshness.UNAVAILABLE;
        Integer available = null;
        Integer occupied = null;
        Instant lastUpdated = null;
        Integer capacity = facility.capacityTotal();

        boolean mayLive = publicationPolicy.mayContributeLiveOccupancy(linked);
        Instant now = clock.instant();
        var policy = new OccupancyFreshnessPolicy(
                Duration.ofSeconds(facility.agingAfterSeconds()),
                Duration.ofSeconds(facility.staleAfterSeconds()));
        if (mayLive && snapshot.isPresent()) {
            var value = snapshot.get();
            freshness = policy.classify(value.sourceAgeSeconds(), value.fetchedAt(), now, value.valid(),
                    // A reading stored as UNAVAILABLE, or without a free-space count, is not LIVE.
                    value.publishable());
            if (freshness == MunicipalOccupancyFreshness.LIVE
                    || freshness == MunicipalOccupancyFreshness.AGING) {
                available = value.availableSpaces();
                occupied = value.occupiedSpaces();
            }
            if (value.capacityTotal() != null) {
                capacity = value.capacityTotal();
            }
            lastUpdated = value.fetchedAt();
        } else if (!mayLive) {
            available = null;
            occupied = null;
            freshness = MunicipalOccupancyFreshness.UNAVAILABLE;
        }

        // Suppress capacity that could only come from unpublished IZELMAN inventory.
        if (!mayLive
                && linked.stream().anyMatch(MunicipalSourceIdentity::isIzelmanFacilityInventory)
                && !publicationPolicy.mayContributeIzelmanInventoryFields(linked)
                && !publicationPolicy.mayContributeOsmFields(linked)) {
            capacity = null;
        }
        boolean withheld = IsparkOccupancyPublicationPolicy.suppressOccupancyForLinkedSources(
                linked, facility.isparkSourceMetadataJson());
        if (withheld) {
            freshness = MunicipalOccupancyFreshness.UNAVAILABLE;
            available = null;
            occupied = null;
        }
        if (snapshot.isEmpty()
                && IsparkOccupancyPublicationPolicy.mustWithholdIsparkOccupancy(
                        linked, facility.isparkSourceMetadataJson())) {
            var inventory = occupancy.latestForFacility(facility.id());
            if (inventory.isPresent() && inventory.get().capacityTotal() != null) {
                capacity = inventory.get().capacityTotal();
            }
            if (lastUpdated == null && inventory.isPresent()) {
                lastUpdated = inventory.get().fetchedAt();
            }
        }

        String liveSource = ParkingProviderCatalog.liveOccupancyAuthoritySource(
                        publicationPolicy.publishableSourceKeys(linked))
                .orElse(null);
        MunicipalOpenState stated = MunicipalOpenStatePolicy.stated(liveSource, facility.metadataOf(liveSource));
        // The reading that the city's word came with; a withheld İSPARK one is not in `snapshot`.
        var reading = snapshot.or(() -> occupancy.latestForFacility(facility.id())).filter(any -> mayLive);
        boolean staleReading = reading
                .map(value -> policy.isStale(value.sourceAgeSeconds(), value.fetchedAt(), now))
                .orElse(true);
        if (reading.isPresent() && staleReading && (withheld || stated == MunicipalOpenState.CLOSED)) {
            // The car park may have opened since: an old reading that says closed is an old reading.
            freshness = MunicipalOccupancyFreshness.STALE;
        }

        DisplayProvenance display = displayProvenance(facility, linked);
        String availabilitySource = available == null ? null : liveSource;
        String publishedKey = publishedRecordKey(facility, linked).orElse(null);
        return new FacilityView(
                facility.id(),
                facility.shownName(),
                facility.operatorName(),
                facility.facilityType(),
                facility.addressText(),
                facility.latitude(),
                facility.longitude(),
                capacity,
                available,
                occupied,
                freshness,
                display.attribution(),
                display.sourceLabel(),
                lastUpdated,
                availabilitySource,
                facility.shownAccess(),
                new MunicipalSourceFacts(staleReading ? null : stated, facility.listDateOf(publishedKey),
                        facility.hoursAndFeesOf(publishedKey)));
    }

    /** The source of the record the row carries; nothing when that source is linked but not published. */
    private Optional<String> publishedRecordKey(
            MunicipalFacilityRepository.Facility facility, Set<String> linked) {
        return Optional.ofNullable(facility.sourceRecord())
                .map(MunicipalFacilityRepository.SourceRecord::sourceKey)
                .filter(publicationPolicy.publishableSourceKeys(linked)::contains);
    }

    /**
     * When İSPARK is linked and not explicitly open, do not use {@code latestForFacility}:
     * that row may be the closed İSPARK snapshot. Publish only another live-occupancy
     * authority's snapshot, if one exists.
     */
    private java.util.Optional<MunicipalOccupancySnapshotRepository.Snapshot> occupancySnapshot(
            MunicipalFacilityRepository.Facility facility, Set<String> linked, OccupancyLookup occupancy) {
        if (!IsparkOccupancyPublicationPolicy.mustWithholdIsparkOccupancy(
                linked, facility.isparkSourceMetadataJson())) {
            return occupancy.latestForFacility(facility.id());
        }
        return linked.stream()
                .filter(key -> !MunicipalSourceIdentity.isIspark(key))
                .filter(ParkingProviderCatalog::supportsLiveOccupancy)
                .sorted()
                .map(key -> occupancy.latestForFacilityAndSourceKey(facility.id(), key))
                .flatMap(java.util.Optional::stream)
                .findFirst();
    }

    /**
     * Prefetch occupancy for a facility list in a bounded number of queries
     * (one latest-per-facility query plus at most one per alternate live-occupancy
     * source key needed for İSPARK withhold cases).
     */
    private OccupancyLookup prefetchOccupancy(List<MunicipalFacilityRepository.Facility> facilities) {
        if (facilities.isEmpty()) {
            return OccupancyLookup.empty();
        }
        List<UUID> ids = facilities.stream().map(MunicipalFacilityRepository.Facility::id).toList();
        Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> byFacility =
                new HashMap<>(snapshots.latestForFacilities(ids));
        Map<String, Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot>> bySource = new HashMap<>();
        for (MunicipalFacilityRepository.Facility facility : facilities) {
            Set<String> linked = linkedKeys(facility);
            if (!IsparkOccupancyPublicationPolicy.mustWithholdIsparkOccupancy(
                    linked, facility.isparkSourceMetadataJson())) {
                continue;
            }
            for (String key : linked) {
                if (MunicipalSourceIdentity.isIspark(key)) {
                    continue;
                }
                if (!ParkingProviderCatalog.supportsLiveOccupancy(key)) {
                    continue;
                }
                bySource.computeIfAbsent(key, k -> new HashMap<>(
                        snapshots.latestForFacilitiesAndSourceKey(ids, k)));
            }
        }
        return new OccupancyLookup(byFacility, bySource);
    }

    /** Request-scoped occupancy cache backed by bounded batch queries. */
    private static final class OccupancyLookup {
        private final Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> byFacility;
        private final Map<String, Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot>> bySource;

        private OccupancyLookup(
                Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> byFacility,
                Map<String, Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot>> bySource) {
            this.byFacility = byFacility;
            this.bySource = bySource;
        }

        static OccupancyLookup empty() {
            return new OccupancyLookup(Map.of(), Map.of());
        }

        java.util.Optional<MunicipalOccupancySnapshotRepository.Snapshot> latestForFacility(UUID facilityId) {
            return java.util.Optional.ofNullable(byFacility.get(facilityId));
        }

        java.util.Optional<MunicipalOccupancySnapshotRepository.Snapshot> latestForFacilityAndSourceKey(
                UUID facilityId, String sourceKey) {
            Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> map = bySource.get(sourceKey);
            if (map == null) {
                return java.util.Optional.empty();
            }
            return java.util.Optional.ofNullable(map.get(facilityId));
        }
    }

    private DisplayProvenance displayProvenance(
            MunicipalFacilityRepository.Facility facility, Set<String> linked) {
        Set<String> publishable = publicationPolicy.publishableSourceKeys(linked);
        boolean izelmanInventoryPublishable = publicationPolicy.mayContributeIzelmanInventoryFields(linked);
        if (publishable.contains(MunicipalSourceIdentity.IZUM)) {
            // Keep IZUM attribution even when it mentions IZELMAN in a disclaimer.
            return new DisplayProvenance(IZUM_SOURCE_LABEL, IZUM_ATTRIBUTION);
        }
        if (publishable.contains(MunicipalSourceIdentity.ISPARK)) {
            return new DisplayProvenance(ISPARK_SOURCE_LABEL, ISPARK_ATTRIBUTION);
        }
        if (publishable.contains(MunicipalSourceIdentity.OSM) && !izelmanInventoryPublishable) {
            return new DisplayProvenance(OSM_SOURCE_LABEL, OSM_ATTRIBUTION);
        }
        if (publishable.contains(MunicipalSourceIdentity.OSM)) {
            return new DisplayProvenance(
                    facility.sourceLabel() != null ? facility.sourceLabel() : OSM_SOURCE_LABEL,
                    facility.attribution() != null ? facility.attribution() : OSM_ATTRIBUTION);
        }
        if (izelmanInventoryPublishable) {
            return new DisplayProvenance(facility.sourceLabel(), facility.attribution());
        }
        return new DisplayProvenance(facility.sourceLabel(), facility.attribution());
    }

    private boolean isDiscoverable(MunicipalFacilityRepository.Facility facility) {
        return publicationPolicy.isFacilityPublishable(linkedKeys(facility), facility.primarySourceKey());
    }

    private static Set<String> linkedKeys(MunicipalFacilityRepository.Facility facility) {
        Set<String> linked = MunicipalSourceIdentity.normalizeKeys(facility.linkedSourceKeys());
        if (!linked.isEmpty()) {
            return linked;
        }
        if (facility.primarySourceKey() != null && !facility.primarySourceKey().isBlank()) {
            return Set.of(facility.primarySourceKey().trim());
        }
        return Set.of();
    }

    private static void validate(double lat, double lng, int radius, int limit) {
        if (!Double.isFinite(lat) || lat < -90 || lat > 90
                || !Double.isFinite(lng) || lng < -180 || lng > 180
                || radius <= 0 || radius > 50000 || limit <= 0 || limit > 100) {
            throw new IllegalArgumentException("invalid nearby query");
        }
    }

    private record DisplayProvenance(String sourceLabel, String attribution) {}
}
