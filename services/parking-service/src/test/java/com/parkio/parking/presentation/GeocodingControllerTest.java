package com.parkio.parking.presentation;

import static com.parkio.parking.application.geocoding.GeocodeSearchOutcome.answered;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeNear;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodeSearchOutcome;
import com.parkio.parking.application.geocoding.GeocodingService;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mockito;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * HTTP-contract tests for {@code GET /api/v1/geocoding/search} via a standalone
 * MockMvc (controller + the real {@link GlobalExceptionHandler}), so no Spring
 * context, datasource or Redis is needed. The {@link GeocodingService} is mocked.
 */
class GeocodingControllerTest {

    private static final String USER_ID = UUID.randomUUID().toString();

    private GeocodingService service;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = Mockito.mock(GeocodingService.class);
        Clock clock = Clock.fixed(Instant.parse("2026-06-24T10:00:00Z"), ZoneOffset.UTC);
        mockMvc = MockMvcBuilders
                .standaloneSetup(new GeocodingController(service))
                .setControllerAdvice(new GlobalExceptionHandler(clock))
                .build();
    }

    @Test
    void returnsResultsWrappedInEnvelope() throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN))).thenReturn(answered(List.of(
                new GeocodeResult("123", "Konak Pier, İzmir", "Konak Pier", "Konak, İzmir", 38.42, 27.14))));

        mockMvc.perform(get("/api/v1/geocoding/search").param("q", "Konak Pier").header("X-User-Id", USER_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.degraded").value(false))
                .andExpect(jsonPath("$.results.length()").value(1))
                .andExpect(jsonPath("$.results[0].id").value("123"))
                .andExpect(jsonPath("$.results[0].primary").value("Konak Pier"))
                .andExpect(jsonPath("$.results[0].secondary").value("Konak, İzmir"))
                .andExpect(jsonPath("$.results[0].lat").value(38.42))
                .andExpect(jsonPath("$.results[0].lng").value(27.14));
    }

    @ParameterizedTest
    @ValueSource(strings = {"Konak", "Alsancak", "Karşıyaka", "Vali Nevzat Ayaz Lisesi"})
    void commonTurkishPlaceQueriesReturnOkWhenProviderHasResults(String query) throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN))).thenReturn(answered(List.of(
                new GeocodeResult("tr-1", query + ", İzmir", query, "İzmir", 38.42, 27.14))));

        mockMvc.perform(get("/api/v1/geocoding/search").param("q", query).header("X-User-Id", USER_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.results.length()").value(1))
                .andExpect(jsonPath("$.results[0].primary").value(query));
    }

    @Test
    void providerDegradationSurfacesAsEmptyResultsMarkedDegraded() throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN)))
                .thenReturn(GeocodeSearchOutcome.unanswered());

        mockMvc.perform(get("/api/v1/geocoding/search").param("q", "nowhere").header("X-User-Id", USER_ID))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.degraded").value(true))
                .andExpect(jsonPath("$.results.length()").value(0));
    }

    @Test
    void missingUserIdIsRejected() throws Exception {
        mockMvc.perform(get("/api/v1/geocoding/search").param("q", "Konak Pier"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    @Test
    void validationErrorMapsToBadRequest() throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN)))
                .thenThrow(new IllegalArgumentException("Query must be 3–256 chars."));

        mockMvc.perform(get("/api/v1/geocoding/search").param("q", "ab").header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
    }

    // --- near point (#811) ---

    @Test
    void withoutLatAndLngTheServiceGetsNoNearPoint() throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN))).thenReturn(answered(List.of()));

        mockMvc.perform(get("/api/v1/geocoding/search").param("q", "Konak Pier").header("X-User-Id", USER_ID))
                .andExpect(status().isOk());

        verify(service).search("Konak Pier", null, null, GeocodeCaller.SIGNED_IN);
    }

    @Test
    void latAndLngArePassedToTheServiceAsTheNearPoint() throws Exception {
        when(service.search(any(), any(), any(), eq(GeocodeCaller.SIGNED_IN))).thenReturn(answered(List.of()));

        mockMvc.perform(get("/api/v1/geocoding/search")
                        .param("q", "Konak Pier")
                        .param("limit", "10")
                        .param("lat", "38.4189")
                        .param("lng", "27.1287")
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isOk());

        verify(service).search("Konak Pier", 10, new GeocodeNear(38.4189, 27.1287), GeocodeCaller.SIGNED_IN);
    }

    @ParameterizedTest
    @CsvSource({
            "lat, 38.42",
            "lng, 27.14"
    })
    void oneCoordinateWithoutTheOtherIsRejected(String name, String value) throws Exception {
        mockMvc.perform(get("/api/v1/geocoding/search")
                        .param("q", "Konak Pier")
                        .param(name, value)
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        verifyNoInteractions(service);
    }

    @ParameterizedTest
    @CsvSource({
            "90.5, 27.14",
            "-91, 27.14",
            "38.42, 180.5",
            "38.42, -181",
            "NaN, 27.14",
            "38.42, Infinity"
    })
    void outOfRangeOrNonFiniteCoordinatesAreRejected(String lat, String lng) throws Exception {
        mockMvc.perform(get("/api/v1/geocoding/search")
                        .param("q", "Konak Pier")
                        .param("lat", lat)
                        .param("lng", lng)
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        verifyNoInteractions(service);
    }

    /** Plain decimals only, as on the public endpoint: Java's number syntax is not part of the API. */
    @ParameterizedTest
    @ValueSource(strings = {"1e1", "0x1p3", "38.42d", "38.42f", "+38.42", ""})
    void coordinatesThatAreNotPlainDecimalsAreRejected(String lat) throws Exception {
        mockMvc.perform(get("/api/v1/geocoding/search")
                        .param("q", "Konak Pier")
                        .param("lat", lat)
                        .param("lng", "27.14")
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        verifyNoInteractions(service);
    }

    @Test
    void nonNumericCoordinateIsRejected() throws Exception {
        mockMvc.perform(get("/api/v1/geocoding/search")
                        .param("q", "Konak Pier")
                        .param("lat", "north")
                        .param("lng", "27.14")
                        .header("X-User-Id", USER_ID))
                .andExpect(status().isBadRequest());
        verifyNoInteractions(service);
    }
}
