package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.MunicipalFacilityQueryService.FacilityView;
import com.parkio.parking.application.RegistryPublicationService;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.registry.PublicProvenancePublicationPolicy;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.config.RegistryProperties;
import com.parkio.parking.infrastructure.metrics.ProvenancePublicationMetrics;
import com.parkio.parking.presentation.dto.MunicipalFacilityResponse;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;

class MunicipalFacilityControllerProvenanceTest {

    @Test
    void theDetailOfAStreetNamesTheListOfTheCity() {
        MunicipalFacilityResponse street = detail(true, true).getBody();

        assertThat(street.id()).isEqualTo(view(1).id());
        assertThat(street.contributingSourceKeys()).containsExactly("izelman-roadside-parking");
        assertThat(street.selectedFieldProvenanceSummary())
                .containsOnlyKeys(PublicProvenancePublicationPolicy.PUBLIC_FIELD_ALLOWLIST)
                .containsEntry("NAME", "izelman-roadside-parking");
    }

    @Test
    void theDetailOfAStreetNamesNoSourceWhileProvenanceIsNotPublished() {
        MunicipalFacilityResponse street = detail(true, false).getBody();

        assertThat(street.id()).isEqualTo(view(1).id());
        assertThat(street.contributingSourceKeys()).isNull();
        assertThat(street.selectedFieldProvenanceSummary()).isNull();
    }

    @Test
    void anIdThatIsNeitherACarParkNorAStreetIsNotFound() {
        assertThat(detail(false, true).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** The apps look for what they saved by the id they asked for; what is known about the sources is İZUM's. */
    @Test
    void aSavedRowThatAnotherOneReplacedAnswersUnderItsOwnId() {
        UUID saved = view(1).id();
        MunicipalFacilityQueryService query = mock(MunicipalFacilityQueryService.class);
        when(query.findById(saved)).thenReturn(Optional.of(view(2)));
        RegistryPublicationService publication = mock(RegistryPublicationService.class);
        when(publication.forFacility(view(2).id())).thenReturn(new RegistryPublicationService.Enrichment(
                List.of("izum-otopark"), Map.of("NAME", "izum-otopark"), null));

        MunicipalFacilityResponse answer = new MunicipalFacilityController(query, publication).byId(saved).getBody();

        assertThat(answer.id()).isEqualTo(saved);
        assertThat(answer.displayName()).isEqualTo(view(2).displayName());
        assertThat(answer.contributingSourceKeys()).containsExactly("izum-otopark");
    }

    private static ResponseEntity<MunicipalFacilityResponse> detail(boolean street, boolean provenance) {
        MunicipalFacilityQueryService query = mock(MunicipalFacilityQueryService.class);
        UUID id = view(1).id();
        when(query.findStreet(id)).thenReturn(street ? Optional.of(view(1)) : Optional.empty());
        RegistryProperties properties = new RegistryProperties();
        properties.setProvenancePublicationEnabled(provenance);
        IzelmanProperties izelman = new IzelmanProperties();
        izelman.setRoadsidePublicationEnabled(true);
        return new MunicipalFacilityController(query, new RegistryPublicationService(
                properties, jdbcWithoutRows(), new MunicipalSourceProperties(), izelman,
                new ProvenancePublicationMetrics(new SimpleMeterRegistry()))).byId(id);
    }

    @Test
    void nearbyReadsTheProvenanceOfTheWholeListWithOneQuery() {
        List<FacilityView> views = List.of(view(1), view(2), view(3));
        MunicipalFacilityQueryService query = mock(MunicipalFacilityQueryService.class);
        when(query.nearby(38.4, 27.1, 1000, 100)).thenReturn(views);
        RegistryProperties properties = new RegistryProperties();
        properties.setProvenancePublicationEnabled(true);
        JdbcClient jdbc = jdbcWithoutRows();
        RegistryPublicationService publication = new RegistryPublicationService(
                properties, jdbc, new MunicipalSourceProperties(), new IzelmanProperties(),
                new ProvenancePublicationMetrics(new SimpleMeterRegistry()));

        List<MunicipalFacilityResponse> responses =
                new MunicipalFacilityController(query, publication).nearby(38.4, 27.1, null, null, null);

        assertThat(responses).extracting(MunicipalFacilityResponse::id)
                .containsExactlyElementsOf(views.stream().map(FacilityView::id).toList());
        assertThat(responses).allSatisfy(response -> {
            assertThat(response.contributingSourceKeys()).isEmpty();
            assertThat(response.selectedFieldProvenanceSummary()).isEmpty();
        });
        verify(jdbc, times(1)).sql(anyString());
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static JdbcClient jdbcWithoutRows() {
        JdbcClient jdbc = mock(JdbcClient.class);
        JdbcClient.StatementSpec statement = mock(JdbcClient.StatementSpec.class);
        JdbcClient.MappedQuerySpec mapped = mock(JdbcClient.MappedQuerySpec.class);
        when(jdbc.sql(anyString())).thenReturn(statement);
        when(statement.param(anyString(), any())).thenReturn(statement);
        when(statement.query(any(RowMapper.class))).thenReturn(mapped);
        when(mapped.list()).thenReturn(List.of());
        return jdbc;
    }

    private static FacilityView view(int index) {
        return new FacilityView(
                UUID.fromString(String.format("00000000-0000-0000-0000-%012d", index)),
                "Facility " + index, "Operator", MunicipalFacilityType.OFF_STREET, "Address",
                38.4, 27.1 + index * 0.001, 100, null, null, MunicipalOccupancyFreshness.UNAVAILABLE,
                "attribution", "source", null, null, MunicipalAccessClassification.PUBLIC);
    }
}
