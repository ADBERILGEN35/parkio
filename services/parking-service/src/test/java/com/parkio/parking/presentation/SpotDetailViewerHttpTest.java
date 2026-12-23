package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * The spot answer as each viewer gets it over HTTP: the driver who claimed a spot can open it again
 * while their record holds it, and everyone else still gets "not found" for it; and every signed-in
 * viewer is told whether they own the spot, without being told who does. Runs on the clock of
 * {@link ParkingSessionControllerTest} (09:00), so both share one application context.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(ParkingSessionControllerTest.FixedClockConfiguration.class)
class SpotDetailViewerHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";
    private static final Instant NOW = Instant.parse("2026-07-21T09:00:00Z");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingSpotRepository spots;

    @BeforeEach
    void clearState() {
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_sessions");
    }

    @Test
    void theClaimerReopensTheTakenSpotWithTheirRecordAndAStrangerStillGetsNotFound() throws Exception {
        UUID claimer = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        UUID spotId = listedSpot(owner);
        String record = JsonPath.read(claim(claimer, spotId)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(), "$.parkingSessionId");

        String body = detail(spotId, claimer)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(spotId.toString()))
                .andExpect(jsonPath("$.status").value("FILLED"))
                .andExpect(jsonPath("$.parkingSessionId").value(record))
                .andExpect(jsonPath("$.claimUndoableUntil").value("2026-07-21T09:05:00Z"))
                // C28 item 1, 02:20Z amendment: the listing's end as stored, not null.
                .andExpect(jsonPath("$.expiresAt").value("2026-07-21T09:10:00Z"))
                .andExpect(jsonPath("$.communityWarning").value(nullValue()))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain(owner.toString(), "ownerUserId", "confidenceScore");

        detail(spotId, UUID.randomUUID())
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
    }

    @Test
    void afterTheClaimIsTakenBackTheClaimerSeesTheListedSpotLikeAnyoneElse() throws Exception {
        UUID claimer = UUID.randomUUID();
        UUID spotId = listedSpot(UUID.randomUUID());
        String record = JsonPath.read(claim(claimer, spotId)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(), "$.parkingSessionId");
        mockMvc.perform(authenticated(post("/api/v1/parking/sessions/{id}/cancel", record), claimer)
                        .header("Idempotency-Key", UUID.randomUUID().toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.claimUndoResult").value("SPOT_REOPENED"));

        for (UUID viewer : new UUID[] {claimer, UUID.randomUUID()}) {
            detail(spotId, viewer)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.status").value("ACTIVE"))
                    .andExpect(jsonPath("$.expiresAt").value("2026-07-21T09:10:00Z"))
                    .andExpect(jsonPath("$.parkingSessionId").value(nullValue()))
                    .andExpect(jsonPath("$.claimUndoableUntil").value(nullValue()));
        }
    }

    @Test
    void theSpotAnswerTellsTheSignedInViewerWhetherTheyOwnTheSpotAndNeverWhoDoes() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID spotId = listedSpot(owner);

        detail(spotId, owner)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(true));
        // A moderator owns the spot here as anyone else does: by the owner id, not by the role.
        detail(spotId, owner, "USER,MODERATOR")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(true));
        String stranger = detail(spotId, UUID.randomUUID())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(false))
                .andReturn().getResponse().getContentAsString();
        detail(spotId, UUID.randomUUID(), "MODERATOR")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(false));
        assertThat(stranger).doesNotContain(owner.toString(), "ownerUserId");

        verify(spotId, UUID.randomUUID())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(false));
        UUID claimer = UUID.randomUUID();
        claim(claimer, spotId)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(false));
        detail(spotId, claimer)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasKey("viewerOwnsSpot")))
                .andExpect(jsonPath("$.viewerOwnsSpot").value(false));
        detail(spotId, owner)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("FILLED"))
                .andExpect(jsonPath("$.viewerOwnsSpot").value(true));
    }

    @Test
    void theOwnerReadsTheSameCommunityWarningInTheirOwnSpotsAsEveryoneElse() throws Exception {
        for (String[] report : new String[][] {
                {"FILLED", "MAYBE_TAKEN", "FILLED"}, {"ILLEGAL_OR_RISKY", "REPORTED_RISKY", "SUSPICIOUS"}}) {
            UUID owner = UUID.randomUUID();
            UUID spotId = listedSpot(owner);
            for (ResultActions own : ownAnswers(owner, spotId)) {
                own.andExpect(jsonPath("$..communityWarning").value(contains(nullValue())));
            }

            verify(spotId, UUID.randomUUID(), report[0]).andExpect(status().isOk());
            detail(spotId, UUID.randomUUID()).andExpect(jsonPath("$.communityWarning").value(report[1]));
            for (ResultActions own : ownAnswers(owner, spotId)) {
                own.andExpect(jsonPath("$..communityWarning").value(contains(report[1])));
            }

            // A second report takes the spot off the map, and the warning with it.
            verify(spotId, UUID.randomUUID(), report[0]).andExpect(status().isOk());
            for (ResultActions own : ownAnswers(owner, spotId)) {
                own.andExpect(jsonPath("$..status").value(contains(report[2])))
                        .andExpect(jsonPath("$..communityWarning").value(contains(nullValue())));
            }
        }
    }

    private List<ResultActions> ownAnswers(UUID owner, UUID spotId) throws Exception {
        return List.of(
                mockMvc.perform(authenticated(get("/api/v1/parking/my-spots"), owner)).andExpect(status().isOk()),
                mockMvc.perform(authenticated(get("/api/v1/parking/my-spots/{spotId}", spotId), owner))
                        .andExpect(status().isOk()));
    }

    @Test
    void aRequestWithoutAUserGetsNoSpotAnswerAtAll() throws Exception {
        UUID spotId = listedSpot(UUID.randomUUID());

        mockMvc.perform(get("/api/v1/parking/spots/{spotId}", spotId).header("X-Gateway-Auth", GATEWAY_SECRET))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    /** A published community spot of {@code owner}, listed until 09:10 on the test clock. */
    private UUID listedSpot(UUID owner) {
        ParkingSpot spot = spots.save(new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), ParkingSpotStatus.ACTIVE, 1.0, 0, 0,
                NOW.plusSeconds(600), NOW, NOW, null, NOW, NOW.plusSeconds(86_400), 0, NOW, null, null));
        jdbc.update("INSERT INTO parking_spot_status_history (id, spot_id, previous_status, new_status, reason, created_at)"
                + " VALUES (?, ?, 'PENDING_VALIDATION', 'ACTIVE', 'AI_PASSED', ?)",
                UUID.randomUUID(), spot.id(), java.sql.Timestamp.from(NOW.minusSeconds(1)));
        return spot.id();
    }

    private ResultActions detail(UUID spotId, UUID viewer) throws Exception {
        return mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}", spotId), viewer));
    }

    private ResultActions detail(UUID spotId, UUID viewer, String roles) throws Exception {
        return mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}", spotId), viewer)
                .header("X-User-Roles", roles));
    }

    private ResultActions claim(UUID userId, UUID spotId) throws Exception {
        return mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/claim", spotId), userId)
                .header("Idempotency-Key", UUID.randomUUID().toString()));
    }

    private ResultActions verify(UUID spotId, UUID userId) throws Exception {
        return verify(spotId, userId, "AVAILABLE");
    }

    private ResultActions verify(UUID spotId, UUID userId, String result) throws Exception {
        return mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/verify", spotId), userId)
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"result\":\"" + result + "\"}"));
    }

    private static MockHttpServletRequestBuilder authenticated(
            MockHttpServletRequestBuilder request, UUID userId) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", userId);
    }
}
