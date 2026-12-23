package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.VehicleType;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * CL-F38b: the authenticated nearby search validates coordinates like Public Explore
 * does. Non-finite or out-of-range values are a 400 before any spot query runs or a
 * search-log row (user id + coordinates) is written.
 */
@SpringBootTest
@AutoConfigureMockMvc
class NearbySpotSearchValidationHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ModerationPolicy moderationPolicy;

    // The spot query is PostGIS (ST_DWithin), which this H2 context cannot run. The search log
    // does not depend on it: the mock answers with no spots, and the log is real.
    @MockitoBean
    private ParkingSpotRepository spots;

    @BeforeEach
    void clearSearchLogs() {
        jdbc.update("DELETE FROM parking_spot_search_logs");
    }

    @ParameterizedTest(name = "lat={0} lng={1} radius={2}")
    @CsvSource({
            "NaN, 29.0, ''",
            "41.0, NaN, ''",
            "Infinity, 29.0, ''",
            "41.0, -Infinity, ''",
            "91, 29.0, ''",
            "-90.5, 29.0, ''",
            "41.0, 181, ''",
            "41.0, -180.5, ''",
            "41.0, 29.0, NaN",
            "41.0, 29.0, Infinity"})
    void invalidSearchIsRejectedBeforeAnyQueryOrLog(String lat, String lng, String radius) throws Exception {
        var request = get("/api/v1/parking/spots/nearby")
                .header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", UUID.randomUUID().toString())
                .param("lat", lat)
                .param("lng", lng);
        if (!radius.isEmpty()) {
            request.param("radius", radius);
        }

        mockMvc.perform(request)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM parking_spot_search_logs", Integer.class))
                .isZero();
    }

    /**
     * #669: a map left open refetches every 30 s. The repeats are answered, but only the first
     * search of an area writes a search-log row.
     */
    @Test
    void repeatedSearchOfTheSameAreaIsLoggedOnce() throws Exception {
        UUID user = UUID.randomUUID();

        search(user, "41.0", "29.0");
        search(user, "41.0", "29.0");
        // About 45 m north: the same area.
        search(user, "41.0004", "29.0");

        assertThat(searchLogRows()).isOne();
    }

    /** #669: a search of a new area is logged, however recent the last one was. */
    @Test
    void searchOfANewAreaIsLogged() throws Exception {
        UUID user = UUID.randomUUID();

        search(user, "41.0", "29.0");
        // About 1.1 km north.
        search(user, "41.01", "29.0");

        assertThat(searchLogRows()).isEqualTo(2);
    }

    /**
     * PC-1: the check Smart Return makes before a person's return searches around their home. The person
     * searched nothing, so the place must not end up in the search log, and the caller says no user id.
     */
    @Test
    void theAutomaticSearchAroundAHomeIsAnsweredButNeverLogged() throws Exception {
        ParkingSpot listed = listedSpot();
        when(spots.findNearby(anyDouble(), anyDouble(), anyDouble(), anyInt())).thenReturn(List.of(listed));

        mockMvc.perform(get("/internal/parking/spots/nearby")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .param("lat", "41.0")
                        .param("lng", "29.0")
                        .param("radius", "1000")
                        .param("limit", "5"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].length()").value(4))
                .andExpect(jsonPath("$[0].id").value(listed.id().toString()))
                .andExpect(jsonPath("$[0].addressText").value("Main St"))
                .andExpect(jsonPath("$[0].status").value("ACTIVE"))
                .andExpect(jsonPath("$[0].expiresAt").isNotEmpty());

        assertThat(searchLogRows()).isZero();
    }

    @Test
    void theAutomaticSearchNeedsTheServiceSecretAndChecksItsCoordinates() throws Exception {
        mockMvc.perform(get("/internal/parking/spots/nearby").param("lat", "41.0").param("lng", "29.0"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/internal/parking/spots/nearby")
                        .header("X-Gateway-Auth", GATEWAY_SECRET).param("lat", "91").param("lng", "29.0"))
                .andExpect(status().isBadRequest());
    }

    /** PC-9: the answer is built from spots already read; a transaction takes a connection for each of them. */
    @Test
    void buildingTheAnswerOpensNoTransactionPerSpot() throws Exception {
        List<Boolean> inTransaction = new ArrayList<>();
        List<ParkingSpot> found = IntStream.range(0, 10).mapToObj(n -> {
            ParkingSpot spot = spy(listedSpot());
            doAnswer(call -> {
                inTransaction.add(TransactionSynchronizationManager.isActualTransactionActive());
                return call.callRealMethod();
            }).when(spot).communityWarning(any(), anyBoolean());
            return spot;
        }).toList();
        when(spots.findNearby(anyDouble(), anyDouble(), anyDouble(), anyInt())).thenReturn(found);

        search(UUID.randomUUID(), "41.0", "29.0");

        assertThat(inTransaction).hasSize(10).containsOnly(false);
    }

    private ParkingSpot listedSpot() {
        Instant now = Instant.now();
        ParkingSpot spot = ParkingSpot.create(UUID.randomUUID(), UUID.randomUUID(), 41.0, 29.0, "Main St", null, false,
                Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, LegalStatus.LEGAL, Set.of(), now, moderationPolicy);
        assertThat(spot.applyAiValidationPassed(now, moderationPolicy)).isTrue();
        return spot;
    }

    private void search(UUID user, String lat, String lng) throws Exception {
        mockMvc.perform(get("/api/v1/parking/spots/nearby")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("X-User-Id", user.toString())
                        .param("lat", lat)
                        .param("lng", lng))
                .andExpect(status().isOk());
    }

    private Integer searchLogRows() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM parking_spot_search_logs", Integer.class);
    }
}
