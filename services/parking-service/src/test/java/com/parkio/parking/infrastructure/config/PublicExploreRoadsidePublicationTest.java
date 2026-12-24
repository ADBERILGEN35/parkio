package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalTwins;
import com.parkio.parking.application.PublicExploreQueryService;
import com.parkio.parking.application.PublicExploreQueryService.DiscoveryQuery;
import com.parkio.parking.application.PublicExploreQueryService.DiscoveryResult;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort.RoadsideSegment;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Turning roadside publication off removes the İZELMAN roadside segments from anonymous Explore at once,
 * although they stay stored as published until the next import.
 */
class PublicExploreRoadsidePublicationTest {
    private static final Instant NOW = Instant.parse("2026-11-20T10:00:00Z");
    private static final UUID SEGMENT = UUID.fromString("00000000-0000-0000-0000-00000000abcd");

    private final RoadsideDiscoveryQueryPort roadside = mock(RoadsideDiscoveryQueryPort.class);
    private final IzelmanProperties izelman = new IzelmanProperties();

    @BeforeEach
    void storedPublishedSegments() {
        when(roadside.countNearby(38.42, 27.14, 5_000, Set.of())).thenReturn(1L);
        when(roadside.nearby(38.42, 27.14, 5_000, 6, Set.of())).thenReturn(List.of(new RoadsideSegment(
                SEGMENT, "Synthetic roadside", "Synthetic Street", 38.4201, 27.1401, 12, NOW, null)));
    }

    @Test
    void withRoadsidePublicationOffExploreShowsNoRoadsideSegment() {
        izelman.setRoadsidePublicationEnabled(false);

        DiscoveryResult result = discover();

        assertThat(result.facilities()).isEmpty();
        assertThat(result.municipalTotalInScope()).isZero();
    }

    @Test
    void withRoadsidePublicationOnExploreShowsThePublishedSegments() {
        izelman.setRoadsidePublicationEnabled(true);

        DiscoveryResult result = discover();

        assertThat(result.facilities()).extracting(PublicExploreQueryService.FacilityView::id)
                .containsExactly(SEGMENT);
        assertThat(result.municipalTotalInScope()).isEqualTo(1L);
    }

    private DiscoveryResult discover() {
        PublicExploreProperties explore = new PublicExploreProperties();
        explore.setEnabled(true);
        explore.setAllowedSourceFamilies(List.of("IZELMAN"));
        PublicExploreQueryService service = new ParkingInfrastructureConfig().publicExploreQueryService(
                mock(MunicipalFacilityRepository.class),
                mock(MunicipalOccupancySnapshotRepository.class),
                roadside,
                new MunicipalTwins(mock(MunicipalTwinRepository.class), new MunicipalSourceProperties().getDiscovery()),
                explore,
                izelman,
                Clock.fixed(NOW, ZoneOffset.UTC));
        return service.discover(new DiscoveryQuery(38.42, 27.14, 5_000, null));
    }
}
