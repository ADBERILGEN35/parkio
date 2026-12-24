package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * What an account may do with claims, over HTTP (owner decision 2026-12-24): ending the record of a claim inside
 * the undo window gives the spot back as a cancel does, a spot given back is not claimed by the same driver again,
 * and an account claims at most 6 spots in 60 minutes and 20 in 24 hours, whatever it does with its records.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(CommunityClaimRulesHttpTest.MovableClockConfiguration.class)
class CommunityClaimRulesHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final Instant START = Instant.parse("2026-12-24T09:00:00Z");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private MovableClock clock;

    @BeforeEach
    void clearState() {
        clock.now = START;
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_sessions");
    }

    @Test
    void endingTheRecordInsideTheWindowGivesTheSpotBackAsACancelDoes() throws Exception {
        UUID driver = UUID.randomUUID();
        UUID spotId = listedSpot();
        String record = claimed(driver, spotId);
        String key = UUID.randomUUID().toString();
        clock.advance(Duration.ofMinutes(4));

        for (int attempt = 0; attempt < 2; attempt++) {
            end(driver, record, "complete", key)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.status").value("CANCELLED"))
                    .andExpect(jsonPath("$.completionType").value("MANUAL"))
                    .andExpect(jsonPath("$.endedAt").value("2026-12-24T09:04:00Z"))
                    .andExpect(jsonPath("$.claimUndoableUntil").value(nullValue()))
                    .andExpect(jsonPath("$.claimUndoResult").value("SPOT_REOPENED"));
        }

        detail(spotId, UUID.randomUUID())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ACTIVE"))
                .andExpect(jsonPath("$.expiresAt").value("2026-12-24T09:10:00Z"));
        assertThat(events("ParkingSpotClaimUndone")).isEqualTo(1);
        assertThat(events("ParkingSessionCancelled")).isEqualTo(1);
        assertThat(events("ParkingSessionCompleted")).isZero();
    }

    @Test
    void endingTheRecordAtTheEndOfTheWindowCompletesItAndTheSpotStaysTaken() throws Exception {
        UUID driver = UUID.randomUUID();
        UUID spotId = listedSpot();
        String record = claimed(driver, spotId);
        clock.advance(Duration.ofMinutes(5));

        end(driver, record, "complete", UUID.randomUUID().toString())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("COMPLETED"))
                .andExpect(jsonPath("$.claimUndoResult").value(nullValue()));

        detail(spotId, UUID.randomUUID()).andExpect(status().isNotFound());
        assertThat(events("ParkingSpotClaimUndone")).isZero();
        assertThat(events("ParkingSessionCompleted")).isEqualTo(1);
    }

    @Test
    void aSpotGivenBackIsNotClaimedAgainByTheSameDriverAlsoWithoutTheRecord() throws Exception {
        for (String ending : new String[] {"cancel", "complete"}) {
            UUID driver = UUID.randomUUID();
            UUID spotId = listedSpot();
            String record = claimed(driver, spotId);
            end(driver, record, ending, UUID.randomUUID().toString()).andExpect(status().isOk());

            claim(driver, spotId, UUID.randomUUID().toString())
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("SPOT_ALREADY_GIVEN_BACK"));
            mockMvc.perform(authenticated(delete("/api/v1/parking/sessions/{id}", record), driver))
                    .andExpect(status().isNoContent());
            claim(driver, spotId, UUID.randomUUID().toString())
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("SPOT_ALREADY_GIVEN_BACK"));

            claim(UUID.randomUUID(), spotId, UUID.randomUUID().toString()).andExpect(status().isOk());
        }
    }

    @Test
    void theSeventhClaimWithinAnHourIsRefusedWithItsWaitWhateverHappenedToTheRecords() throws Exception {
        UUID driver = UUID.randomUUID();
        for (int claim = 0; claim < 6; claim++) {
            String record = claimed(driver, listedSpot());
            // Given back at once, kept and ended later, or deleted: each was a claim.
            if (claim % 2 == 0) {
                clock.advance(Duration.ofMinutes(6));
            }
            end(driver, record, "complete", UUID.randomUUID().toString()).andExpect(status().isOk());
            mockMvc.perform(authenticated(delete("/api/v1/parking/sessions/{id}", record), driver))
                    .andExpect(status().isNoContent());
        }
        // 09:18 now, and the first claim was at 09:00.
        UUID spotId = listedSpot(Duration.ofHours(1));
        String key = UUID.randomUUID().toString();

        claim(driver, spotId, key)
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string(HttpHeaders.RETRY_AFTER, "2520"))
                .andExpect(jsonPath("$.code").value("CLAIM_LIMIT_REACHED"));
        detail(spotId, UUID.randomUUID())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ACTIVE"));
        assertThat(sessions(driver)).isZero();

        claim(UUID.randomUUID(), listedSpot(), UUID.randomUUID().toString()).andExpect(status().isOk());

        clock.advance(Duration.ofSeconds(2519));
        claim(driver, spotId, key)
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string(HttpHeaders.RETRY_AFTER, "1"));
        // No refusal was stored for the key: the same request succeeds once there is room.
        clock.advance(Duration.ofSeconds(1));
        claim(driver, spotId, key).andExpect(status().isOk());
    }

    @Test
    void theTwentyFirstClaimWithinADayIsRefusedUntilTheFirstIsADayOld() throws Exception {
        UUID driver = UUID.randomUUID();
        for (int claim = 0; claim < 20; claim++) {
            String record = claimed(driver, listedSpot());
            clock.advance(Duration.ofMinutes(12));
            end(driver, record, "complete", UUID.randomUUID().toString()).andExpect(status().isOk());
        }
        // Four hours later: five claims in the last hour, twenty since the first.
        claim(driver, listedSpot(), UUID.randomUUID().toString())
                .andExpect(status().isTooManyRequests())
                .andExpect(header().string(HttpHeaders.RETRY_AFTER, "72000"))
                .andExpect(jsonPath("$.code").value("CLAIM_LIMIT_REACHED"));

        clock.advance(Duration.ofHours(20));
        claim(driver, listedSpot(), UUID.randomUUID().toString()).andExpect(status().isOk());
    }

    /** A spot of another owner, published now and listed for ten minutes. */
    private UUID listedSpot() {
        return listedSpot(Duration.ofMinutes(10));
    }

    private UUID listedSpot(Duration listing) {
        Instant now = clock.now;
        ParkingSpot spot = spots.save(new ParkingSpot(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                now.plus(listing), now, now, null, now, now.plusSeconds(86_400), 0, now, null, null));
        return spot.id();
    }

    /** Claims the spot and answers the id of the parking record it started. */
    private String claimed(UUID driver, UUID spotId) throws Exception {
        return JsonPath.read(claim(driver, spotId, UUID.randomUUID().toString())
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(), "$.parkingSessionId");
    }

    private ResultActions claim(UUID driver, UUID spotId, String key) throws Exception {
        return mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/claim", spotId), driver)
                .header("Idempotency-Key", key));
    }

    private ResultActions end(UUID driver, String record, String action, String key) throws Exception {
        return mockMvc.perform(authenticated(
                        post("/api/v1/parking/sessions/{id}/{action}", record, action), driver)
                .header("Idempotency-Key", key));
    }

    private ResultActions detail(UUID spotId, UUID viewer) throws Exception {
        return mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}", spotId), viewer));
    }

    private static MockHttpServletRequestBuilder authenticated(MockHttpServletRequestBuilder request, UUID user) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET).header("X-User-Id", user);
    }

    private long events(String type) {
        return jdbc.queryForObject("SELECT count(*) FROM outbox_events WHERE event_type = ?", Long.class, type);
    }

    private long sessions(UUID driver) {
        return jdbc.queryForObject("SELECT count(*) FROM parking_sessions WHERE user_id = ?", Long.class, driver);
    }

    static final class MovableClock extends Clock {

        private volatile Instant now = START;

        void advance(Duration step) {
            now = now.plus(step);
        }

        @Override
        public Instant instant() {
            return now;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class MovableClockConfiguration {

        @Bean
        @Primary
        MovableClock communityClaimRulesTestClock() {
            return new MovableClock();
        }
    }
}
