package com.parkio.parking.presentation;

import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import java.net.URI;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * C28 item 4 over the whole filter chain and error handling: every answer of the facilities nearby list
 * says whether the roadside nearby list is published, also the answers no handler builds. These are the
 * gateway check's 401, a missing or mistyped coordinate (400 {@code MALFORMED_REQUEST}), a refused query
 * (400 {@code INVALID_REQUEST}) and an unexpected failure (500). Other paths do not get the header.
 * Runs once with the roadside switches off (the default) and once with all three on.
 */
abstract class RoadsidePublishedHeaderHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String HEADER = "X-Parkio-Roadside-Published";
    private static final String NEARBY = "/api/v1/parking/facilities/nearby";

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private MunicipalFacilityQueryService facilities;

    abstract boolean published();

    @Test
    void aListCarriesTheHeader() throws Exception {
        when(facilities.nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), anySet())).thenReturn(List.of());

        mockMvc.perform(throughTheGateway(NEARBY).param("lat", "38.42").param("lng", "27.14"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray())
                .andExpect(header().string(HEADER, expected()));
    }

    @ParameterizedTest(name = "lat={0} lng={1}")
    @CsvSource({
            "     , 27.14",
            "38.42,      ",
            "abc  , 27.14",
            "38.42, east "
    })
    void aMissingOrMistypedCoordinateIsRefusedWithTheHeader(String lat, String lng) throws Exception {
        MockHttpServletRequestBuilder request = throughTheGateway(NEARBY);
        if (lat != null) {
            request.param("lat", lat);
        }
        if (lng != null) {
            request.param("lng", lng);
        }

        mockMvc.perform(request)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"))
                .andExpect(header().string(HEADER, expected()));
        verifyNoInteractions(facilities);
    }

    @Test
    void aRequestThatDidNotComeThroughTheGatewayIsRefusedWithTheHeader() throws Exception {
        mockMvc.perform(get(NEARBY).param("lat", "38.42").param("lng", "27.14"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"))
                .andExpect(header().string(HEADER, expected()));
        verifyNoInteractions(facilities);
    }

    @Test
    void aRefusedQueryCarriesTheHeader() throws Exception {
        when(facilities.nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), anySet()))
                .thenThrow(new IllegalArgumentException("radiusMeters must be between 1 and 5000"));

        mockMvc.perform(throughTheGateway(NEARBY).param("lat", "38.42").param("lng", "27.14"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"))
                .andExpect(header().string(HEADER, expected()));
    }

    @Test
    void anUnexpectedFailureCarriesTheHeader() throws Exception {
        when(facilities.nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), anySet()))
                .thenThrow(new RuntimeException("facility store unavailable"));

        mockMvc.perform(throughTheGateway(NEARBY).param("lat", "38.42").param("lng", "27.14"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
                .andExpect(header().string(HEADER, expected()));
    }

    /** Spring MVC routes these spellings to the list too: segments are decoded and {@code ;} parameters dropped. */
    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {
            "/api/v1/parking/facilities/near%62y",
            "/api/v1/parking/facilities/%6Eearby",
            "/api/v1/parking/facilities/nearby;x=1",
            "/api/v1/parking/facilities;y=2/nearby"
    })
    void anotherSpellingOfTheListCarriesTheHeader(String rawPath) throws Exception {
        when(facilities.nearby(anyDouble(), anyDouble(), anyInt(), anyInt(), anySet())).thenReturn(List.of());

        mockMvc.perform(get(URI.create(rawPath + "?lat=38.42&lng=27.14")).header("X-Gateway-Auth", GATEWAY_SECRET))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$").isArray())
                .andExpect(header().string(HEADER, expected()));
    }

    @Test
    void otherPathsDoNotCarryTheHeader() throws Exception {
        mockMvc.perform(throughTheGateway("/api/v1/parking/facilities/" + UUID.randomUUID()))
                .andExpect(header().doesNotExist(HEADER));
        mockMvc.perform(throughTheGateway(NEARBY + "/extra").param("lat", "38.42").param("lng", "27.14"))
                .andExpect(header().doesNotExist(HEADER));
        mockMvc.perform(get("/api/v1/parking/spots/nearby").param("lat", "38.42").param("lng", "27.14"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().doesNotExist(HEADER));
    }

    private String expected() {
        return String.valueOf(published());
    }

    private static MockHttpServletRequestBuilder throughTheGateway(String path) {
        return get(path).header("X-Gateway-Auth", GATEWAY_SECRET);
    }

    @SpringBootTest
    @AutoConfigureMockMvc
    static class WithRoadsideSwitchedOff extends RoadsidePublishedHeaderHttpTest {
        @Override
        boolean published() {
            return false;
        }
    }

    @SpringBootTest(properties = {
            "parkio.municipal.enabled=true",
            "parkio.municipal.izelman.enabled=true",
            "parkio.municipal.izelman.roadside-publication-enabled=true"
    })
    @AutoConfigureMockMvc
    static class WithRoadsidePublished extends RoadsidePublishedHeaderHttpTest {
        @Override
        boolean published() {
            return true;
        }
    }
}
