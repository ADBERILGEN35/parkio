package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.externalsource.provider.ParkingProviderCatalog;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.config.PublicExploreProperties;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class PublicExploreQueryServiceTest {
    private static final Instant NOW = Instant.parse("2026-09-04T10:00:00Z");
    private static final Set<String> IZUM_KEYS = Set.of(MunicipalSourceIdentity.IZUM);
    private static final Set<String> BOTH_KEYS =
            Set.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.ISPARK);

    private final MunicipalTwinRepository twins = mock(MunicipalTwinRepository.class);

    @Test
    void defaultDiscoveryUsesFixedIzmirCenterRadiusAndLimitSix() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(13L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(IntStream.range(0, 6)
                        .mapToObj(i -> facility(UUID.randomUUID(), 38.4237, 27.1428, MunicipalSourceIdentity.IZUM))
                        .toList());

        var result = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null));

        assertThat(result.facilities()).hasSize(6);
        assertThat(result.municipalTotalInScope()).isEqualTo(13L);
        assertThat(result.municipalHiddenCount()).isEqualTo(7L);
        assertThat(result.communitySpotCountInScope()).isNull();
        verify(facilities).publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of());
        verify(facilities, never()).nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), anySet());
    }

    @Test
    void locationQueryChangesMunicipalProximityScope() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.45, 27.15, 1_500, IZUM_KEYS, Set.of())).thenReturn(4L);
        when(facilities.publicExploreNearby(38.45, 27.15, 1_500, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(UUID.randomUUID(), 38.45, 27.15, MunicipalSourceIdentity.IZUM)));

        var result = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(38.45, 27.15, 1_500, null));

        assertThat(result.facilities()).hasSize(1);
        assertThat(result.municipalTotalInScope()).isEqualTo(4L);
        assertThat(result.municipalHiddenCount()).isEqualTo(3L);
        verify(facilities).publicExploreNearby(38.45, 27.15, 1_500, 6, IZUM_KEYS, Set.of());
    }

    @Test
    void kadikoyOriginUsesSuppliedCoordinatesNotIzmirCenter() {
        double kadikoyLat = 40.9901;
        double kadikoyLng = 29.0290;
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        UUID id = UUID.randomUUID();
        when(facilities.countPublicExploreNearby(kadikoyLat, kadikoyLng, 5_000, BOTH_KEYS, Set.of())).thenReturn(2L);
        when(facilities.publicExploreNearby(kadikoyLat, kadikoyLng, 5_000, 6, BOTH_KEYS, Set.of()))
                .thenReturn(List.of(facility(id, kadikoyLat, kadikoyLng, MunicipalSourceIdentity.ISPARK)));
        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.ISPARK))
                .thenReturn(Optional.empty());

        var result = service(facilities, snapshots, enabledFamilies("IZUM", "ISPARK"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(kadikoyLat, kadikoyLng, null, null));

        assertThat(result.facilities()).hasSize(1);
        assertThat(result.facilities().getFirst().sourceLabel())
                .isEqualTo(ParkingProviderCatalog.ISPARK_DISPLAY_NAME);
        assertThat(result.facilities().getFirst().attribution())
                .isEqualTo(ParkingProviderCatalog.ISPARK_ATTRIBUTION);
        verify(facilities).publicExploreNearby(kadikoyLat, kadikoyLng, 5_000, 6, BOTH_KEYS, Set.of());
        verify(facilities, never()).publicExploreNearby(
                eq(38.4237), eq(27.1428), anyInt(), anyInt(), any(), any());
    }

    @Test
    void mixedProvidersRespectGlobalLimitAndRowSpecificAttribution() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        UUID izumId = UUID.fromString("00000000-0000-0000-0000-000000000001");
        UUID isparkId = UUID.fromString("00000000-0000-0000-0000-000000000002");
        when(facilities.countPublicExploreNearby(40.99, 29.03, 5_000, BOTH_KEYS, Set.of())).thenReturn(9L);
        when(facilities.publicExploreNearby(40.99, 29.03, 5_000, 6, BOTH_KEYS, Set.of()))
                .thenReturn(List.of(
                        facility(izumId, 40.9902, 29.0291, MunicipalSourceIdentity.IZUM),
                        facility(isparkId, 40.9903, 29.0292, MunicipalSourceIdentity.ISPARK,
                                "{\"isOpen\":1}")));
        when(snapshots.latestForFacilityAndSourceKey(izumId, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 20, 50, NOW.minusSeconds(5), 5L, true)));
        when(snapshots.latestForFacilityAndSourceKey(isparkId, MunicipalSourceIdentity.ISPARK))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        200, 40, 80, NOW.minusSeconds(5), 5L, true)));

        var result = service(facilities, snapshots, enabledFamilies("IZUM", "ISPARK"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(40.99, 29.03, null, null));

        assertThat(result.facilities()).hasSize(2);
        assertThat(result.municipalTotalInScope()).isEqualTo(9L);
        assertThat(result.municipalHiddenCount()).isEqualTo(7L);
        var byId = result.facilities().stream()
                .collect(java.util.stream.Collectors.toMap(
                        PublicExploreQueryService.FacilityView::id,
                        java.util.function.Function.identity()));
        assertThat(byId.get(izumId).sourceLabel()).isEqualTo(ParkingProviderCatalog.IZUM_DISPLAY_NAME);
        assertThat(byId.get(izumId).availableSpaces()).isEqualTo(50);
        assertThat(byId.get(isparkId).sourceLabel()).isEqualTo(ParkingProviderCatalog.ISPARK_DISPLAY_NAME);
        assertThat(byId.get(isparkId).availableSpaces()).isEqualTo(80);
        verify(snapshots).latestForFacilityAndSourceKey(izumId, MunicipalSourceIdentity.IZUM);
        verify(snapshots).latestForFacilityAndSourceKey(isparkId, MunicipalSourceIdentity.ISPARK);
        verify(snapshots, never()).latestForFacilityAndSourceKey(izumId, MunicipalSourceIdentity.ISPARK);
        verify(snapshots, never()).latestForFacilityAndSourceKey(isparkId, MunicipalSourceIdentity.IZUM);
    }

    @Test
    void aPageReadsItsOccupancyInOneBatchPerPublishingSource() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        UUID izumA = UUID.fromString("00000000-0000-0000-0000-000000000011");
        UUID izumB = UUID.fromString("00000000-0000-0000-0000-000000000012");
        UUID ispark = UUID.fromString("00000000-0000-0000-0000-000000000013");
        when(facilities.countPublicExploreNearby(40.99, 29.03, 5_000, BOTH_KEYS, Set.of())).thenReturn(3L);
        when(facilities.publicExploreNearby(40.99, 29.03, 5_000, 6, BOTH_KEYS, Set.of()))
                .thenReturn(List.of(
                        facility(izumA, 40.9901, 29.0291, MunicipalSourceIdentity.IZUM),
                        facility(ispark, 40.9903, 29.0292, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":1}"),
                        facility(izumB, 40.9902, 29.0293, MunicipalSourceIdentity.IZUM)));
        when(snapshots.latestRecordedForFacilitiesAndSourceKey(any(), eq(MunicipalSourceIdentity.IZUM)))
                .thenReturn(java.util.Map.of(izumB, new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 20, 50, NOW.minusSeconds(5), 5L, true)));
        when(snapshots.latestRecordedForFacilitiesAndSourceKey(any(), eq(MunicipalSourceIdentity.ISPARK)))
                .thenReturn(java.util.Map.of(ispark, new MunicipalOccupancySnapshotRepository.Snapshot(
                        200, 40, 80, NOW.minusSeconds(5), 5L, true)));

        var result = new PublicExploreQueryService(facilities, snapshots, mock(RoadsideDiscoveryQueryPort.class),
                new MunicipalTwins(twins, new MunicipalSourceProperties().getDiscovery()),
                enabledFamilies("IZUM", "ISPARK"), Clock.fixed(NOW, ZoneOffset.UTC))
                .discover(new PublicExploreQueryService.DiscoveryQuery(40.99, 29.03, null, null));

        var byId = result.facilities().stream()
                .collect(java.util.stream.Collectors.toMap(
                        PublicExploreQueryService.FacilityView::id,
                        java.util.function.Function.identity()));
        assertThat(byId.get(izumB).availableSpaces()).isEqualTo(50);
        assertThat(byId.get(ispark).availableSpaces()).isEqualTo(80);
        assertThat(byId.get(izumA).availableSpaces()).isNull();
        assertThat(byId.get(izumA).availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        verify(snapshots).latestRecordedForFacilitiesAndSourceKey(
                List.of(izumA, izumB), MunicipalSourceIdentity.IZUM);
        verify(snapshots).latestRecordedForFacilitiesAndSourceKey(List.of(ispark), MunicipalSourceIdentity.ISPARK);
        verify(snapshots, never()).latestForFacilityAndSourceKey(any(), any());
        verify(snapshots, never()).latestForFacilitiesAndSourceKey(any(), any());
    }

    @Test
    void ingestionEnabledDoesNotImplyPublicationWithoutAllowlist() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        PublicExploreProperties properties = new PublicExploreProperties();
        properties.setEnabled(true);
        properties.setAllowedSourceFamilies(List.of("IZUM"));

        service(facilities, snapshots, properties)
                .discover(new PublicExploreQueryService.DiscoveryQuery(40.99, 29.03, null, null));

        verify(facilities).publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), eq(IZUM_KEYS), any());
        verify(facilities, never())
                .publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), eq(BOTH_KEYS), any());
    }

    @Test
    void hiddenMunicipalRowsAreNeverReturnedBeyondVisibleCap() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        List<MunicipalFacilityRepository.Facility> visible = IntStream.range(0, 6)
                .mapToObj(i -> facility(
                        UUID.fromString("00000000-0000-0000-0000-00000000000" + i),
                        38.4237,
                        27.1428,
                        MunicipalSourceIdentity.IZUM))
                .toList();
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(13L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of())).thenReturn(visible);

        var result = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, 6));

        assertThat(result.facilities()).hasSize(6);
        assertThat(result.facilities()).extracting(PublicExploreQueryService.FacilityView::id)
                .containsExactlyElementsOf(visible.stream().map(MunicipalFacilityRepository.Facility::id).toList());
        assertThat(result.municipalHiddenCount()).isEqualTo(7L);
    }

    @Test
    void publishesAvailabilityOnlyForCanonicalLiveOrAgingStates() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(1L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(id, 38.4237, 27.1428, MunicipalSourceIdentity.IZUM)));

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(10), 10L, true)));
        var live = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(live.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(live.availableSpaces()).isEqualTo(90);

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(40), 30L, true)));
        var aging = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(aging.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.AGING);
        assertThat(aging.availableSpaces()).isEqualTo(90);

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(60), 60L, true)));
        var stale = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(stale.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.STALE);
        assertThat(stale.availableSpaces()).isNull();

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(10), 10L, false)));
        var invalid = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(invalid.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.INVALID);
        assertThat(invalid.availableSpaces()).isNull();

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.empty());
        var unavailable = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(unavailable.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(unavailable.availableSpaces()).isNull();
    }

    @Test
    void izumReadingsStoredUnavailableOrWithoutAFreeCountAreNotLive() {
        // CL-F22 (d): a closed İZUM car park (stored UNAVAILABLE) and one without a free count.
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(1L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(id, 38.4237, 27.1428, MunicipalSourceIdentity.IZUM)));

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(10), 10L, true, false)));
        var closed = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(closed.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(closed.availableSpaces()).isNull();
        assertThat(closed.capacityTotal()).isEqualTo(120);

        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        null, 30, null, NOW.minusSeconds(10), 10L, true)));
        var noFreeCount = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();
        assertThat(noFreeCount.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(noFreeCount.availableSpaces()).isNull();
    }

    @Test
    void closedIsparkWithPositiveEmptyCapacityPublishesUnavailableAndOmitsSpaces() {
        UUID id = UUID.fromString("81279bd3-5c60-42a1-81bc-8255e22a1a48");
        var view = discoverIspark(
                facility(id, 40.9712, 28.7185, MunicipalSourceIdentity.ISPARK,
                        "{\"isOpen\":0,\"district\":\"AVCILAR\",\"workHours\":\"Kapalı\"}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, NOW.minusSeconds(5), 5L, true));

        assertThat(view.id()).isEqualTo(id);
        assertThat(view.displayName()).isEqualTo("Konak Otopark");
        assertThat(view.capacityTotal()).isEqualTo(270);
        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.sourceLabel()).isEqualTo(ParkingProviderCatalog.ISPARK_DISPLAY_NAME);
    }

    /** DQ-1: what the city says about now, only while its reading is younger than the source's stale limit. */
    @ParameterizedTest
    @CsvSource({
        "0,  60, CLOSED, UNAVAILABLE",
        "0, 899, CLOSED, UNAVAILABLE",
        "0, 900,       , STALE",
        "0, 960,       , STALE",
        "1,  60, OPEN,   LIVE",
        "1, 899, OPEN,   AGING",
        "1, 960,       , STALE",
        "7,  60,       , UNAVAILABLE",
        "7, 960,       , STALE",
    })
    void isparkOpenStateHoldsOnlyWhileTheReadingIsYoung(
            int isOpen, long readSecondsAgo, MunicipalOpenState state, MunicipalOccupancyFreshness freshness) {
        var view = discoverIspark(
                liveFacility(UUID.randomUUID(), MunicipalSourceIdentity.ISPARK, "{\"isOpen\":" + isOpen + "}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, NOW.minusSeconds(readSecondsAgo), null, true));

        assertThat(view.facts().openState()).isEqualTo(state);
        assertThat(view.availabilityFreshness()).isEqualTo(freshness);
        assertThat(view.availableSpaces() != null).isEqualTo(state == MunicipalOpenState.OPEN);
        assertThat(view.capacityTotal()).isEqualTo(270);
    }

    /** A closed İZUM car park is stored without a count that may be published, whatever the age (CL-F22). */
    @ParameterizedTest
    @CsvSource({
        "Closed,  60, false, CLOSED, UNAVAILABLE",
        "Closed, 960, false,       , STALE",
        "Opened,  60, true,  OPEN,   LIVE",
        "Opened, 960, true,        , STALE",
        "Opened, 960, false,       , UNAVAILABLE",
        "Tadilat, 60, true,        , LIVE",
    })
    void izumOpenStateHoldsOnlyWhileTheReadingIsYoung(
            String status, long readSecondsAgo, boolean available,
            MunicipalOpenState state, MunicipalOccupancyFreshness freshness) {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = liveFacility(
                UUID.randomUUID(), MunicipalSourceIdentity.IZUM, "{\"status\":\"" + status + "\"}");
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of())).thenReturn(List.of(facility));
        when(snapshots.latestForFacilityAndSourceKey(facility.id(), MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        55, 5, 50, NOW.minusSeconds(readSecondsAgo), null, true, available)));

        var view = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();

        assertThat(view.facts().openState()).isEqualTo(state);
        assertThat(view.availabilityFreshness()).isEqualTo(freshness);
    }

    @Test
    void theAgeTheSourceGaveItsReadingCountsForTheOpenState() {
        var view = discoverIspark(
                liveFacility(UUID.randomUUID(), MunicipalSourceIdentity.ISPARK, "{\"isOpen\":0}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(270, 7, 263, NOW.minusSeconds(60), 900L, true));

        assertThat(view.facts().openState()).isNull();
        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.STALE);
    }

    /** The hours and the free minutes are no reading: an old answer keeps them. */
    @ParameterizedTest
    @ValueSource(longs = {60, 960})
    void theHoursAndFreeMinutesOfIsparkAreSent(long readSecondsAgo) {
        var view = discoverIspark(
                liveFacility(UUID.randomUUID(), MunicipalSourceIdentity.ISPARK,
                        "{\"isOpen\":1,\"workHours\":\"07:00-23:00\",\"freeTimeMinutes\":15}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, NOW.minusSeconds(readSecondsAgo), null, true));

        assertThat(view.facts().hoursAndFees()).isEqualTo(new MunicipalHoursAndFees(
                new MunicipalOpeningHours("07:00", "23:00"), false, null, 15));
    }

    /** "Closed" leaves the answer when the reading is 900 s old, and "24 hours" must not stay there without it. */
    @ParameterizedTest
    @ValueSource(longs = {60, 840, 960})
    void aCarParkThatTheCityLastCalledClosedIsNotOpenAroundTheClock(long readSecondsAgo) {
        var view = discoverIspark(
                liveFacility(UUID.randomUUID(), MunicipalSourceIdentity.ISPARK,
                        "{\"isOpen\":0,\"workHours\":\"24 Saat\",\"freeTimeMinutes\":15}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, NOW.minusSeconds(readSecondsAgo), null, true));

        assertThat(view.facts().hoursAndFees()).isEqualTo(new MunicipalHoursAndFees(null, null, null, 15));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "IZUM    | izmir-izum-otoparklar             | {\"nonstop\":true,\"isPaid\":true}                  | true | true",
        "IZELMAN | izelman-barrier-parking-facilities | {\"openingTime\":\"00:00\",\"closingTime\":\"24:00\"} | true |",
        "OSM     | osm-geofabrik-turkey              | {\"tags\":{\"fee\":\"yes\"}}                      |      |",
    })
    void whatTheOtherSourcesSayAboutHoursAndPayingIsSent(
            String family, String sourceKey, String metadata, Boolean aroundTheClock, Boolean paid) {
        var facilities = mock(MunicipalFacilityRepository.class);
        when(facilities.publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any(), any()))
                .thenReturn(List.of(liveFacility(UUID.randomUUID(), sourceKey, metadata)));

        var view = service(facilities, mock(MunicipalOccupancySnapshotRepository.class), enabledFamilies(family))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities().getFirst();

        assertThat(view.facts().hoursAndFees())
                .isEqualTo(new MunicipalHoursAndFees(null, aroundTheClock, paid, null));
    }

    @Test
    void aCarParkWithoutAReadingHasNoOpenState() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var facility = liveFacility(UUID.randomUUID(), MunicipalSourceIdentity.IZUM, "{\"status\":\"Closed\"}");
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of())).thenReturn(List.of(facility));

        var view = service(facilities, mock(MunicipalOccupancySnapshotRepository.class), enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();

        assertThat(view.facts().openState()).isNull();
        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
    }

    @Test
    void openIsparkPreservesPositiveAvailability() {
        UUID id = UUID.randomUUID();
        var view = discoverIspark(
                facility(id, 40.99, 29.03, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":1}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 40, 80, NOW.minusSeconds(5), 5L, true));

        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(view.availableSpaces()).isEqualTo(80);
    }

    @Test
    void openIsparkPreservesZeroAvailability() {
        UUID id = UUID.randomUUID();
        var view = discoverIspark(
                facility(id, 40.99, 29.03, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":1}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        50, 50, 0, NOW.minusSeconds(5), 5L, true));

        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(view.availableSpaces()).isZero();
    }

    @Test
    void missingNullAndUnrecognizedIsparkOpenStatusAreNotTreatedAsOpen() {
        UUID missingId = UUID.randomUUID();
        UUID nullId = UUID.randomUUID();
        UUID unrecognizedId = UUID.randomUUID();
        var live = new MunicipalOccupancySnapshotRepository.Snapshot(
                80, 39, 41, NOW.minusSeconds(5), 5L, true);

        var missing = discoverIspark(
                facility(missingId, 40.97, 28.71, MunicipalSourceIdentity.ISPARK, null), live);
        var nullStatus = discoverIspark(
                facility(nullId, 40.97, 28.71, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":null}"), live);
        var unrecognized = discoverIspark(
                facility(unrecognizedId, 40.97, 28.71, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":\"maybe\"}"),
                live);

        assertThat(missing.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(missing.availableSpaces()).isNull();
        assertThat(nullStatus.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(nullStatus.availableSpaces()).isNull();
        assertThat(unrecognized.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(unrecognized.availableSpaces()).isNull();
    }

    @Test
    void closedIsparkFacilityRemainsDiscoverable() {
        UUID id = UUID.fromString("d1b866b1-fe41-4ac3-b91b-601a07b57b2a");
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Set<String> isparkKeys = Set.of(MunicipalSourceIdentity.ISPARK);
        when(facilities.countPublicExploreNearby(40.9723, 28.714, 5_000, isparkKeys, Set.of())).thenReturn(1L);
        when(facilities.publicExploreNearby(40.9723, 28.714, 5_000, 6, isparkKeys, Set.of()))
                .thenReturn(List.of(facility(
                        id, 40.9723, 28.714, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":0}")));
        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.ISPARK))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        80, 39, 41, NOW.minusSeconds(5), 5L, true)));

        var result = service(facilities, snapshots, enabledFamilies("ISPARK"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(40.9723, 28.714, 5_000, 6));

        assertThat(result.facilities()).extracting(PublicExploreQueryService.FacilityView::id)
                .containsExactly(id);
        assertThat(result.municipalTotalInScope()).isEqualTo(1L);
        assertThat(result.municipalHiddenCount()).isZero();
        assertThat(result.facilities().getFirst().availabilityFreshness())
                .isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(result.facilities().getFirst().availableSpaces()).isNull();
    }

    @Test
    void isparkStaleSuppressionRemainsIntactForOpenFacilities() {
        UUID id = UUID.randomUUID();
        var view = discoverIspark(
                facility(id, 40.99, 29.03, MunicipalSourceIdentity.ISPARK, "{\"isOpen\":1}"),
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(60), 60L, true));

        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.STALE);
        assertThat(view.availableSpaces()).isNull();
    }

    @Test
    void izumOccupancyIsUnchangedWhenIsparkMetadataWouldBeClosed() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(1L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(
                        id, 38.4237, 27.1428, MunicipalSourceIdentity.IZUM, "{\"isOpen\":0}")));
        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, NOW.minusSeconds(10), 10L, true)));

        var view = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities()
                .getFirst();

        assertThat(view.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(view.availableSpaces()).isEqualTo(90);
    }

    @Test
    void emptySourceAllowlistReturnsNoDataAndDoesNotQueryRepository() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        PublicExploreProperties properties = new PublicExploreProperties();
        properties.setEnabled(true);

        var result = service(facilities, snapshots, properties)
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null));

        assertThat(result.facilities()).isEmpty();
        assertThat(result.municipalTotalInScope()).isZero();
        assertThat(result.communitySpotCountInScope()).isNull();
        verify(facilities, never()).publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any(), any());
    }

    @Test
    void communityAggregateAlwaysWithheldOnPublicDiscover() {
        assertThat(PublicExploreQueryService.withholdCommunityAggregate()).isNull();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(13L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(UUID.randomUUID(), 38.4237, 27.1428, MunicipalSourceIdentity.IZUM)));
        var result = service(facilities, snapshots, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null));
        assertThat(result.communitySpotCountInScope()).isNull();
        assertThat(result.facilities()).hasSize(1);
        assertThat(result.municipalTotalInScope()).isEqualTo(13L);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 7, -1})
    void rejectsInvalidLimit(int limit) {
        assertThatThrownBy(() -> service(
                        mock(MunicipalFacilityRepository.class),
                        mock(MunicipalOccupancySnapshotRepository.class),
                        enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, limit)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 5_001, -10})
    void rejectsInvalidRadius(int radius) {
        assertThatThrownBy(() -> service(
                        mock(MunicipalFacilityRepository.class),
                        mock(MunicipalOccupancySnapshotRepository.class),
                        enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(38.42, 27.14, radius, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void rejectsPartialOrOutOfRangeCoordinates() {
        var svc = service(
                mock(MunicipalFacilityRepository.class),
                mock(MunicipalOccupancySnapshotRepository.class),
                enabledFamilies("izum"));
        assertThatThrownBy(() -> svc.discover(new PublicExploreQueryService.DiscoveryQuery(38.42, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> svc.discover(new PublicExploreQueryService.DiscoveryQuery(null, 27.14, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> svc.discover(new PublicExploreQueryService.DiscoveryQuery(91.0, 27.14, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> svc.discover(new PublicExploreQueryService.DiscoveryQuery(38.42, 181.0, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                        svc.discover(new PublicExploreQueryService.DiscoveryQuery(Double.NaN, 27.14, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() ->
                        svc.discover(new PublicExploreQueryService.DiscoveryQuery(
                                38.42, Double.POSITIVE_INFINITY, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static MunicipalFacilityRepository.Facility facility(
            UUID id, double lat, double lng, String sourceKey) {
        return facility(id, lat, lng, sourceKey, null);
    }

    private static MunicipalFacilityRepository.Facility facility(
            UUID id, double lat, double lng, String sourceKey, String isparkSourceMetadataJson) {
        return new MunicipalFacilityRepository.Facility(
                id, "Konak Otopark", "IZELMAN A.S.", MunicipalFacilityType.OFF_STREET,
                "Konak, Izmir", lat, lng, 120, true, true,
                "ignored", "ignored", 60, 120, sourceKey,
                Set.of(sourceKey), MunicipalAccessClassification.PUBLIC, isparkSourceMetadataJson);
    }

    /** With the limits of the two live sources: aging after 300 s, stale after 900 s. */
    private static MunicipalFacilityRepository.Facility liveFacility(UUID id, String sourceKey, String metadata) {
        return new MunicipalFacilityRepository.Facility(
                id, "Konak Otopark", "IZELMAN A.S.", MunicipalFacilityType.OFF_STREET,
                "Konak, Izmir", 38.4237, 27.1428, 120, true, true,
                "ignored", "ignored", 300, 900, sourceKey,
                Set.of(sourceKey), MunicipalAccessClassification.PUBLIC,
                MunicipalSourceIdentity.isIspark(sourceKey) ? metadata : null,
                new MunicipalFacilityRepository.SourceRecord(sourceKey, "id", metadata, null));
    }

    private PublicExploreQueryService.FacilityView discoverRecordOf(
            String family, String sourceKey, Instant contentAt) {
        var facilities = mock(MunicipalFacilityRepository.class);
        var row = new MunicipalFacilityRepository.Facility(
                UUID.randomUUID(), "Konak Otopark", "IZELMAN A.S.", MunicipalFacilityType.OFF_STREET,
                "Konak, Izmir", 38.4237, 27.1428, 120, false, false,
                "ignored", "ignored", 300, 900, sourceKey,
                Set.of(sourceKey), MunicipalAccessClassification.PUBLIC, null,
                new MunicipalFacilityRepository.SourceRecord(sourceKey, "id", "{}", contentAt));
        when(facilities.publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any(), any()))
                .thenReturn(List.of(row));
        return service(facilities, mock(MunicipalOccupancySnapshotRepository.class), enabledFamilies(family))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null))
                .facilities().getFirst();
    }

    /** İZELMAN's car parks are copied from lists of November 2022: the answer says so. */
    @ParameterizedTest
    @CsvSource({
        "izelman-open-parking-facilities,    2022-11-28",
        "izelman-closed-parking-facilities,  2022-11-25",
        "izelman-barrier-parking-facilities, 2022-11-28",
    })
    void aCarParkFromACityListCarriesTheDayOfTheList(String sourceKey, LocalDate day) {
        var view = discoverRecordOf("IZELMAN", sourceKey, day.atStartOfDay(ZoneOffset.UTC).toInstant());

        assertThat(view.facts().listDate()).isEqualTo(day);
        assertThat(view.dataUpdatedAt()).isNull();
        assertThat(view.sourceLabel()).isEqualTo("Izmir Buyuksehir Belediyesi / IZELMAN");
        assertThat(view.attribution()).isEqualTo("İzmir Metropolitan Municipality / İZELMAN A.Ş.");
    }

    /** The id stays the id of the listed name; only what people read changes. */
    @Test
    void theNamesOfTheAnswerAreWrittenForPeople() {
        var facilities = mock(MunicipalFacilityRepository.class);
        UUID barrier = UUID.randomUUID();
        UUID izum = UUID.randomUUID();
        when(facilities.publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any(), any()))
                .thenReturn(List.of(
                        namedFacility(barrier, IzelmanSourceKeys.BARRIER, "id", "H",
                                "MUSTAFA KEMAL SAHİL BULVARI (99/1 SK İLE  SADIK BEY DURAĞI CİVARI )"),
                        namedFacility(izum, MunicipalSourceIdentity.IZUM, "NEDAP-TR-IZM-014",
                                "14 Plevne Bul. Yol Kenarı Otopark", "")));

        var answer = service(facilities, mock(MunicipalOccupancySnapshotRepository.class),
                enabledFamilies("IZUM", "IZELMAN"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null)).facilities();

        assertThat(answer).extracting(
                        PublicExploreQueryService.FacilityView::id, PublicExploreQueryService.FacilityView::displayName)
                .containsExactlyInAnyOrder(
                        tuple(barrier, "Mustafa Kemal Sahil Bulvarı, H bloğu"),
                        tuple(izum, "Plevne Bul. Yol Kenarı Otopark"));
        assertThat(answer).extracting(PublicExploreQueryService.FacilityView::addressText)
                .contains("MUSTAFA KEMAL SAHİL BULVARI (99/1 SK İLE  SADIK BEY DURAĞI CİVARI )");
    }

    /** Both rows are stored as open to everybody. */
    @Test
    void aCarParkForSubscribersIsNotShownAsOpenToEverybody() {
        var facilities = mock(MunicipalFacilityRepository.class);
        UUID subscribers = UUID.randomUUID();
        UUID everybody = UUID.randomUUID();
        when(facilities.publicExploreNearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any(), any()))
                .thenReturn(List.of(
                        namedFacility(subscribers, IzelmanSourceKeys.CLOSED, "id", "GÖZTEPE KATLI",
                                "SUSUZDEDE PARKI ALTI — ABONE OTOPARKI"),
                        namedFacility(everybody, IzelmanSourceKeys.CLOSED, "id", "KONAK KATLI",
                                "MİLLİ KÜTÜPHANE CAD.")));

        assertThat(service(facilities, mock(MunicipalOccupancySnapshotRepository.class), enabledFamilies("IZELMAN"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null)).facilities())
                .extracting(PublicExploreQueryService.FacilityView::id,
                        PublicExploreQueryService.FacilityView::accessClassification)
                .containsExactlyInAnyOrder(
                        tuple(subscribers, MunicipalAccessClassification.RESTRICTED),
                        tuple(everybody, MunicipalAccessClassification.PUBLIC));
    }

    private static MunicipalFacilityRepository.Facility namedFacility(
            UUID id, String sourceKey, String externalId, String name, String address) {
        return new MunicipalFacilityRepository.Facility(
                id, name, "İZELMAN A.Ş.", MunicipalFacilityType.OFF_STREET, address, 38.4237, 27.1428, 110,
                false, false, "ignored", "ignored", 300, 900, sourceKey, Set.of(sourceKey),
                MunicipalAccessClassification.PUBLIC, null,
                new MunicipalFacilityRepository.SourceRecord(sourceKey, externalId, "{}", null));
    }

    @ParameterizedTest
    @CsvSource({
        "IZUM,   izmir-izum-otoparklar",
        "ISPARK, istanbul-ispark-parks",
        "OSM,    osm-geofabrik-turkey",
    })
    void aCarParkFromAnUndatedSourceHasNoListDate(String family, String sourceKey) {
        assertThat(discoverRecordOf(family, sourceKey, Instant.parse("2026-12-01T00:00:00Z")).facts().listDate())
                .isNull();
        assertThat(discoverRecordOf(family, sourceKey, null).facts().listDate()).isNull();
    }

    /** The time of our import read like a reading of the street; nobody reads a street. */
    @Test
    void aStreetCarriesTheDayOfTheListAndNoReadingTime() {
        var view = PublicExploreQueryService.projectRoadside(new RoadsideDiscoveryQueryPort.RoadsideSegment(
                UUID.randomUUID(), "1393 SK.", "1393 SK. ÜZERİNDEKİ OTOPARK CEPLERİ", 38.43, 27.14, 61,
                Instant.parse("2022-11-25T00:00:00Z"), "{\"opens\":\"07:00\",\"closes\":\"21:00\"}"));

        assertThat(view.displayName()).isEqualTo("1393 Sk.");
        assertThat(view.facts().hoursAndFees()).isEqualTo(new MunicipalHoursAndFees(
                new MunicipalOpeningHours("07:00", "21:00"), false, null, null));
        assertThat(view.facts().listDate()).isEqualTo(LocalDate.parse("2022-11-25"));
        assertThat(view.dataUpdatedAt()).isNull();
    }

    private PublicExploreQueryService.FacilityView discoverIspark(
            MunicipalFacilityRepository.Facility facility,
            MunicipalOccupancySnapshotRepository.Snapshot snapshot) {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        Set<String> isparkKeys = Set.of(MunicipalSourceIdentity.ISPARK);
        when(facilities.countPublicExploreNearby(facility.latitude(), facility.longitude(), 5_000, isparkKeys, Set.of()))
                .thenReturn(1L);
        when(facilities.publicExploreNearby(facility.latitude(), facility.longitude(), 5_000, 6, isparkKeys, Set.of()))
                .thenReturn(List.of(facility));
        when(snapshots.latestForFacilityAndSourceKey(facility.id(), MunicipalSourceIdentity.ISPARK))
                .thenReturn(Optional.of(snapshot));
        return service(facilities, snapshots, enabledFamilies("ISPARK"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(
                        facility.latitude(), facility.longitude(), 5_000, 6))
                .facilities()
                .getFirst();
    }

    private static PublicExploreProperties enabledFamilies(String... families) {
        PublicExploreProperties properties = new PublicExploreProperties();
        properties.setEnabled(true);
        properties.setAllowedSourceFamilies(List.of(families));
        return properties;
    }

    @Test
    void izelmanAllowlistMergesPublishedRoadsideWithUnknownAccessAndUnavailableOccupancy() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var roadside = mock(RoadsideDiscoveryQueryPort.class);
        Set<String> izelmanKeys = Set.of(
                "izelman-open-parking-facilities",
                "izelman-closed-parking-facilities",
                "izelman-barrier-parking-facilities");
        UUID roadsideId = UUID.fromString("00000000-0000-0000-0000-00000000abcd");
        when(facilities.countPublicExploreNearby(38.42, 27.14, 5_000, izelmanKeys, Set.of())).thenReturn(2L);
        when(facilities.publicExploreNearby(38.42, 27.14, 5_000, 6, izelmanKeys, Set.of()))
                .thenReturn(List.of(facility(
                        UUID.fromString("00000000-0000-0000-0000-0000000000aa"),
                        38.421,
                        27.141,
                        "izelman-open-parking-facilities")));
        when(roadside.countNearby(38.42, 27.14, 5_000, Set.of())).thenReturn(48L);
        when(roadside.nearby(38.42, 27.14, 5_000, 6, Set.of()))
                .thenReturn(List.of(new RoadsideDiscoveryQueryPort.RoadsideSegment(
                        roadsideId,
                        "Alsancak roadside sample",
                        "Alsancak",
                        38.4201,
                        27.1401,
                        12,
                        NOW,
                        null)));

        var result = service(facilities, snapshots, roadside, enabledFamilies("IZELMAN"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(38.42, 27.14, 5_000, null));

        assertThat(result.municipalTotalInScope()).isEqualTo(50L);
        assertThat(result.facilities()).extracting(PublicExploreQueryService.FacilityView::id)
                .contains(roadsideId);
        var roadsideView = result.facilities().stream()
                .filter(view -> view.id().equals(roadsideId))
                .findFirst()
                .orElseThrow();
        assertThat(roadsideView.sourceLabel())
                .isEqualTo(PublicExploreQueryService.IZELMAN_ROADSIDE_SOURCE_LABEL);
        assertThat(roadsideView.attribution())
                .isEqualTo(PublicExploreQueryService.IZELMAN_ROADSIDE_ATTRIBUTION);
        assertThat(roadsideView.facilityType()).isEqualTo(MunicipalFacilityType.ON_STREET);
        assertThat(roadsideView.accessClassification()).isEqualTo(MunicipalAccessClassification.UNKNOWN);
        assertThat(roadsideView.availabilityFreshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(roadsideView.availableSpaces()).isNull();
        verify(roadside).nearby(38.42, 27.14, 5_000, 6, Set.of());
    }

    /** The street has a name and a number of places, the "Otopark" of the map has neither. */
    @Test
    void aStreetComesBeforeANearerRowThatOnlySaysCarPark() {
        UUID live = UUID.fromString("00000000-0000-0000-0000-0000000000e1");
        UUID bare = UUID.fromString("00000000-0000-0000-0000-0000000000e2");
        UUID street = UUID.fromString("00000000-0000-0000-0000-0000000000e3");
        var facilities = mock(MunicipalFacilityRepository.class);
        var roadside = mock(RoadsideDiscoveryQueryPort.class);
        var properties = enabledFamilies("IZUM", "IZELMAN", "OSM");
        when(facilities.publicExploreNearby(
                eq(38.42), eq(27.14), eq(5_000), anyInt(), eq(properties.resolvedSourceKeys()), eq(Set.of())))
                .thenReturn(List.of(
                        facility(live, 38.423, 27.14, MunicipalSourceIdentity.IZUM), bareMapRow(bare, 38.421, 27.14)));
        when(roadside.nearby(eq(38.42), eq(27.14), eq(5_000), anyInt(), eq(Set.of())))
                .thenReturn(List.of(new RoadsideDiscoveryQueryPort.RoadsideSegment(
                        street, "1393 SK.", "Alsancak", 38.425, 27.14, 12, NOW, null)));
        var service = service(facilities, mock(MunicipalOccupancySnapshotRepository.class), roadside, properties);

        assertThat(service.discover(new PublicExploreQueryService.DiscoveryQuery(38.42, 27.14, 5_000, null)).facilities())
                .extracting(PublicExploreQueryService.FacilityView::id).containsExactly(live, street, bare);
        assertThat(service.discover(new PublicExploreQueryService.DiscoveryQuery(38.42, 27.14, 5_000, 2)).facilities())
                .extracting(PublicExploreQueryService.FacilityView::id).containsExactly(live, street);
    }

    private static MunicipalFacilityRepository.Facility bareMapRow(UUID id, double lat, double lng) {
        return new MunicipalFacilityRepository.Facility(
                id, "Otopark", null, MunicipalFacilityType.UNKNOWN, null, lat, lng, null, false, false,
                "ignored", "ignored", 60, 120, MunicipalSourceIdentity.OSM,
                Set.of(MunicipalSourceIdentity.OSM), MunicipalAccessClassification.UNKNOWN, null,
                new MunicipalFacilityRepository.SourceRecord(MunicipalSourceIdentity.OSM, "way/1", "{}", null));
    }

    /** Bostanlı Katlı on 2026-12-24: İZUM's row with 101 free places and the city's list, 16 m apart, 254 places both. */
    @Test
    void aCarParkIsOneRowWithTheNumberAndIsCountedOnce() {
        UUID live = UUID.fromString("00000000-0000-0000-0000-0000000000d1");
        UUID listed = UUID.fromString("00000000-0000-0000-0000-0000000000d2");
        UUID street = UUID.fromString("00000000-0000-0000-0000-0000000000d3");
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var roadside = mock(RoadsideDiscoveryQueryPort.class);
        var properties = enabledFamilies("IZUM", "IZELMAN");
        Set<String> keys = properties.resolvedSourceKeys();
        when(twins.reviewedTwins(38.4582, 27.0998, 1_000)).thenReturn(List.of(
                new MunicipalTwinRepository.Twin(listed, false, live),
                new MunicipalTwinRepository.Twin(street, true, live)));
        when(facilities.countPublicExploreNearby(38.4582, 27.0998, 1_000, keys, Set.of(listed))).thenReturn(1L);
        when(facilities.publicExploreNearby(38.4582, 27.0998, 1_000, 6, keys, Set.of(listed)))
                .thenReturn(List.of(facility(live, 38.4582, 27.0998, MunicipalSourceIdentity.IZUM)));
        when(roadside.countNearby(38.4582, 27.0998, 1_000, Set.of(street))).thenReturn(0L);
        when(snapshots.latestForFacilityAndSourceKey(live, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        254, 153, 101, NOW.minusSeconds(30), null, true)));

        var result = service(facilities, snapshots, roadside, properties)
                .discover(new PublicExploreQueryService.DiscoveryQuery(38.4582, 27.0998, 1_000, null));

        assertThat(result.facilities()).extracting(
                        PublicExploreQueryService.FacilityView::id,
                        PublicExploreQueryService.FacilityView::availableSpaces)
                .containsExactly(tuple(live, 101));
        assertThat(result.municipalTotalInScope()).isEqualTo(1L);
        assertThat(result.municipalHiddenCount()).isZero();
        verify(roadside).nearby(38.4582, 27.0998, 1_000, 6, Set.of(street));
    }

    @Test
    void izumOnlyAllowlistDoesNotQueryRoadside() {
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var roadside = mock(RoadsideDiscoveryQueryPort.class);
        when(facilities.countPublicExploreNearby(38.4237, 27.1428, 5_000, IZUM_KEYS, Set.of())).thenReturn(1L);
        when(facilities.publicExploreNearby(38.4237, 27.1428, 5_000, 6, IZUM_KEYS, Set.of()))
                .thenReturn(List.of(facility(UUID.randomUUID(), 38.4237, 27.1428, MunicipalSourceIdentity.IZUM)));

        service(facilities, snapshots, roadside, enabledFamilies("izum"))
                .discover(new PublicExploreQueryService.DiscoveryQuery(null, null, null, null));

        verify(roadside, never()).countNearby(anyDouble(), anyDouble(), anyInt(), any());
        verify(roadside, never()).nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), any());
    }

    private PublicExploreQueryService service(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            PublicExploreProperties properties) {
        return service(facilities, snapshots, mock(RoadsideDiscoveryQueryPort.class), properties);
    }

    private PublicExploreQueryService service(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            RoadsideDiscoveryQueryPort roadside,
            PublicExploreProperties properties) {
        answerBatchFromSingleStubs(snapshots);
        return new PublicExploreQueryService(
                facilities, snapshots, roadside,
                new MunicipalTwins(twins, new MunicipalSourceProperties().getDiscovery()),
                properties, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /**
     * The service reads a page's occupancy in one batch per source; answer each batch from the
     * single-facility stubs of the test, as {@code MunicipalFacilityQueryServiceTest} does.
     */
    private static void answerBatchFromSingleStubs(MunicipalOccupancySnapshotRepository snapshots) {
        if (!org.mockito.Mockito.mockingDetails(snapshots).isMock()) {
            return;
        }
        org.mockito.Mockito.lenient().doAnswer(inv -> {
            java.util.Collection<UUID> ids = inv.getArgument(0);
            String key = inv.getArgument(1);
            java.util.Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> out = new java.util.HashMap<>();
            for (UUID id : ids) {
                Optional.ofNullable(snapshots.latestForFacilityAndSourceKey(id, key))
                        .orElseGet(Optional::empty)
                        .ifPresent(snapshot -> out.put(id, snapshot));
            }
            return out;
        }).when(snapshots).latestRecordedForFacilitiesAndSourceKey(any(), any());
    }
}
