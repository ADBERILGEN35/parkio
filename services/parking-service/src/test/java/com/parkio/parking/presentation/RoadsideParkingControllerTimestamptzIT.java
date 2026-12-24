package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Regression: production roadside nearby failed with
 * {@code conversion to class java.time.Instant from timestamptz not supported}
 * when mapping a timestamptz column via {@code ResultSet#getObject(..., Instant.class)}.
 * Mapping must use {@code getTimestamp(...).toInstant()}.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
class RoadsideParkingControllerTimestamptzIT {
    private static final DockerImageName POSTGIS = PostgisTestImages.dockerImageName();
    private static final UUID SEGMENT_ID = UUID.fromString("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0001");
    private static final UUID LINK_ID = UUID.fromString("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0002");
    private static final Instant IMPORTED_AT = Instant.parse("2026-11-20T12:34:56Z");
    private static final Instant LIST_DATED = Instant.parse("2022-11-25T00:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(POSTGIS)
            .withDatabaseName("parkio_roadside_ts_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired RoadsideParkingController controller;
    @Autowired RoadsideDiscoveryQueryPort discovery;
    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("parkio.municipal.enabled", () -> "true");
        registry.add("parkio.municipal.izelman.enabled", () -> "true");
        registry.add("parkio.municipal.izelman.roadside-publication-enabled", () -> "true");
    }

    @BeforeEach
    void seedPublishedRoadsideWithTimestamptz() {
        jdbc.update("DELETE FROM municipal_roadside_source_links");
        jdbc.update("DELETE FROM municipal_roadside_segments");
        UUID sourceId = jdbc.queryForObject(
                "SELECT id FROM municipal_data_sources WHERE source_key=?",
                UUID.class,
                IzelmanSourceKeys.ROADSIDE);
        assertThat(sourceId).isNotNull();
        java.sql.Timestamp ts = java.sql.Timestamp.from(IMPORTED_AT);
        jdbc.update("""
                INSERT INTO municipal_roadside_segments(
                  id, display_name, district, neighborhood, address_or_description,
                  latitude, longitude, capacity_total, geometry_kind, source_age_classification,
                  publication_status, active, opening_hours_json, source_content_at, created_at, updated_at)
                VALUES (?, 'LİMAN -3', 'Konak', 'Alsancak', 'test roadside',
                  38.438, 27.142, 10, 'POINT', 'HISTORICAL',
                  'PUBLISHED', true, '{"opens":"07:00","closes":"21:00"}', ?, ?, ?)
                """,
                SEGMENT_ID, java.sql.Timestamp.from(LIST_DATED), ts, ts);
        jdbc.update("""
                INSERT INTO municipal_roadside_source_links(
                  id, segment_id, source_id, external_id, raw_record_hash,
                  first_seen_at, last_seen_at, active, created_at, updated_at)
                VALUES (?, ?, ?, 'ext-liman-3', 'hash-liman-3',
                  ?, ?, true, ?, ?)
                """,
                LINK_ID, SEGMENT_ID, sourceId, ts, ts, ts, ts);
    }

    @Test
    void nearbyMapsTimestamptzColumnsWithoutIntegrityFailure() {
        assertThatCode(() -> controller.nearby(38.438, 27.142, 5000, 20))
                .doesNotThrowAnyException();
        List<RoadsideParkingController.RoadsideView> views = controller.nearby(38.438, 27.142, 5000, 20);
        assertThat(views).hasSize(1);
        RoadsideParkingController.RoadsideView view = views.getFirst();
        assertThat(view.id()).isEqualTo(SEGMENT_ID);
        assertThat(view.displayName()).isEqualTo("Liman - 3");
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.sourceAgeClassification()).isEqualTo("HISTORICAL");
    }

    /** The import of 2026 is not a reading of the street: the row says from which day the city's list is. */
    @Test
    void aStreetIsDatedByTheCityListAndNotByOurImport() {
        RoadsideParkingController.RoadsideView view = controller.nearby(38.438, 27.142, 5000, 20).getFirst();
        assertThat(view.sourceListDate()).isEqualTo(LocalDate.parse("2022-11-25"));
        assertThat(view.updatedAt()).isNull();

        assertThat(discovery.nearby(38.438, 27.142, 5000, 6, Set.of()))
                .extracting(RoadsideDiscoveryQueryPort.RoadsideSegment::contentAt).containsExactly(LIST_DATED);
    }

    /** PG-23: the lists show the street, so its id must not lead to "not found". */
    @Test
    void theDetailOfAPublishedStreetAnswersLikeACarPark() throws Exception {
        mvc.perform(throughTheGateway("/api/v1/parking/facilities/" + SEGMENT_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(SEGMENT_ID.toString()))
                .andExpect(jsonPath("$.displayName").value("Liman - 3"))
                .andExpect(jsonPath("$.facilityType").value("ON_STREET"))
                .andExpect(jsonPath("$.addressText").value("test roadside"))
                .andExpect(jsonPath("$.latitude").value(38.438))
                .andExpect(jsonPath("$.longitude").value(27.142))
                .andExpect(jsonPath("$.capacityTotal").value(10))
                .andExpect(jsonPath("$.availableSpaces").value(nullValue()))
                .andExpect(jsonPath("$.freshness").value("UNAVAILABLE"))
                .andExpect(jsonPath("$.lastUpdatedAt").value(nullValue()))
                .andExpect(jsonPath("$.accessClassification").value("UNKNOWN"))
                .andExpect(jsonPath("$.sourceLabel").value("İZELMAN roadside"))
                .andExpect(jsonPath("$.sourceListDate").value("2022-11-25"))
                .andExpect(jsonPath("$.openingHours.opens").value("07:00"))
                .andExpect(jsonPath("$.openingHours.closes").value("21:00"))
                .andExpect(jsonPath("$.openAroundTheClock").value(false))
                .andExpect(jsonPath("$.paid").value(nullValue()));
    }

    @Test
    void aStreetInTheListsCarriesItsHours() throws Exception {
        mvc.perform(throughTheGateway("/api/v1/parking/roadside/nearby?lat=38.438&lng=27.142"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].openingHours.opens").value("07:00"))
                .andExpect(jsonPath("$[0].openingHours.closes").value("21:00"))
                .andExpect(jsonPath("$[0].openAroundTheClock").value(false));
        assertThat(discovery.nearby(38.438, 27.142, 5000, 6, Set.of()).getFirst().facts().hoursAndFees())
                .isEqualTo(new MunicipalHoursAndFees(new MunicipalOpeningHours("07:00", "21:00"), false, null, null));

        jdbc.update("UPDATE municipal_roadside_segments SET opening_hours_json=NULL");

        mvc.perform(throughTheGateway("/api/v1/parking/roadside/nearby?lat=38.438&lng=27.142"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0]").value(hasKey("openingHours")))
                .andExpect(jsonPath("$[0].openingHours").value(nullValue()))
                .andExpect(jsonPath("$[0].openAroundTheClock").value(nullValue()));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "UPDATE municipal_roadside_segments SET publication_status='UNPUBLISHED'",
            "UPDATE municipal_roadside_segments SET active=false",
            "UPDATE municipal_roadside_segments SET latitude=NULL, longitude=NULL",
            "UPDATE municipal_roadside_source_links SET active=false",
            "UPDATE municipal_data_sources SET active=false WHERE source_key='izelman-roadside-parking'"})
    void aStreetThatTheListsDoNotShowHasNoDetail(String hide) throws Exception {
        jdbc.update(hide);
        try {
            assertThat(controller.nearby(38.438, 27.142, 5000, 20)).isEmpty();
            mvc.perform(throughTheGateway("/api/v1/parking/facilities/" + SEGMENT_ID))
                    .andExpect(status().isNotFound());
        } finally {
            jdbc.update("UPDATE municipal_data_sources SET active=true WHERE source_key=?", IzelmanSourceKeys.ROADSIDE);
        }
    }

    /** The phone reads the key as "this row has a detail page", also where the city's list has no date. */
    @Test
    void everyStreetCarriesTheKeyOfTheListDate() throws Exception {
        jdbc.update("UPDATE municipal_roadside_segments SET source_content_at=NULL");

        mvc.perform(throughTheGateway("/api/v1/parking/roadside/nearby?lat=38.438&lng=27.142"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0]").value(hasKey("sourceListDate")))
                .andExpect(jsonPath("$[0].sourceListDate").value(nullValue()));
    }

    private static MockHttpServletRequestBuilder throughTheGateway(String path) {
        return get(path).header("X-Gateway-Auth", "test-only-parkio-gateway-internal-secret-0123456789");
    }

    @Test
    void aWithheldStreetIsNeitherListedNorCounted() {
        assertThat(discovery.countNearby(38.438, 27.142, 5000, Set.of())).isEqualTo(1L);
        assertThat(discovery.countNearby(38.438, 27.142, 5000, Set.of(SEGMENT_ID))).isZero();
        assertThat(discovery.nearby(38.438, 27.142, 5000, 6, Set.of(SEGMENT_ID))).isEmpty();
    }
}
