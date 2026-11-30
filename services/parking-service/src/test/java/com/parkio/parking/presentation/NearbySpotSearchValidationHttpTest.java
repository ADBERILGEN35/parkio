package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.port.ParkingSpotRepository;
import java.util.UUID;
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
