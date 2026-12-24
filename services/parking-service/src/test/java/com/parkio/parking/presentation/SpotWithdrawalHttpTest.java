package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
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
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * The owner takes a spot back, over HTTP (owner decision 2026-12-24): a spot that waits for its review or is
 * listed, and that nobody has taken, ends at once. Its status is one that installed apps know; only its owner
 * and moderators still see it.
 */
@SpringBootTest
@AutoConfigureMockMvc
class SpotWithdrawalHttpTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingSpotRepository spots;

    @Test
    void theOwnerWithdrawsAListedSpotAndNobodyElseGetsItAnyMore() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID stranger = UUID.randomUUID();
        UUID spotId = spot(owner, ParkingSpotStatus.ACTIVE, Instant.now().plus(Duration.ofMinutes(10)));
        perform(get("/api/v1/parking/spots/{id}", spotId), stranger).andExpect(status().isOk());

        // A repeat, for example after a lost answer, needs no key and changes nothing.
        for (int attempt = 0; attempt < 2; attempt++) {
            String answer = withdraw(spotId, owner)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.id").value(spotId.toString()))
                    .andExpect(jsonPath("$.ownerUserId").value(owner.toString()))
                    .andExpect(jsonPath("$.status").value("EXPIRED"))
                    .andExpect(jsonPath("$.endReason").value("WITHDRAWN_BY_OWNER"))
                    .andReturn().getResponse().getContentAsString();
            // It ended now, not at the end of the time it was listed for.
            assertThat(Instant.parse(JsonPath.read(answer, "$.expiresAt")))
                    .isEqualTo(Instant.parse(JsonPath.read(answer, "$.updatedAt")))
                    .isBeforeOrEqualTo(Instant.now());
        }

        perform(get("/api/v1/parking/my-spots"), owner)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].status").value("EXPIRED"))
                .andExpect(jsonPath("$[0].endReason").value("WITHDRAWN_BY_OWNER"));
        perform(get("/api/v1/parking/my-spots/{id}", spotId), owner)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.endReason").value("WITHDRAWN_BY_OWNER"));
        perform(get("/api/v1/parking/spots/{id}", spotId), owner)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.viewerOwnsSpot").value(true))
                .andExpect(jsonPath("$.endReason").value("WITHDRAWN_BY_OWNER"));
        perform(get("/api/v1/parking/spots/{id}", spotId).header("X-User-Roles", "MODERATOR"), stranger)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.endReason").value("WITHDRAWN_BY_OWNER"));

        for (MockHttpServletRequestBuilder request : List.of(
                get("/api/v1/parking/spots/{id}", spotId),
                get("/api/v1/parking/spots/{id}/media-access-url", spotId),
                post("/api/v1/parking/spots/{id}/claim", spotId)
                        .header("Idempotency-Key", UUID.randomUUID().toString()),
                post("/api/v1/parking/spots/{id}/verify", spotId)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON).content("{\"result\":\"AVAILABLE\"}"))) {
            perform(request, stranger)
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
        }
        assertThat(jdbc.queryForList(
                "SELECT payload FROM outbox_events WHERE aggregate_id = ? AND event_type = 'ParkingSpotExpired'",
                String.class, spotId))
                .singleElement().asString()
                .contains("\"reason\":\"WITHDRAWN_BY_OWNER\"", "\"previousStatus\":\"ACTIVE\"");
    }

    @Test
    void aSpotThatWaitsForItsReviewCanBeWithdrawn() throws Exception {
        for (ParkingSpotStatus waiting : List.of(
                ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.PENDING_REVIEW)) {
            UUID owner = UUID.randomUUID();
            withdraw(spot(owner, waiting, null), owner)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.status").value("EXPIRED"))
                    .andExpect(jsonPath("$.endReason").value("WITHDRAWN_BY_OWNER"))
                    .andExpect(jsonPath("$.expiresAt").value(nullValue()));
        }
    }

    @Test
    void aSpotThatEndedOtherwiseIsRefusedWithTheReason() throws Exception {
        UUID owner = UUID.randomUUID();
        Instant later = Instant.now().plus(Duration.ofMinutes(10));
        UUID taken = spot(owner, ParkingSpotStatus.ACTIVE, later);
        perform(post("/api/v1/parking/spots/{id}/claim", taken)
                .header("Idempotency-Key", UUID.randomUUID().toString()), UUID.randomUUID())
                .andExpect(status().isOk());

        for (UUID ended : List.of(taken, spot(owner, ParkingSpotStatus.REJECTED, later),
                spot(owner, ParkingSpotStatus.REVIEW_FAILED, null))) {
            withdraw(ended, owner)
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("SPOT_NOT_WITHDRAWABLE"));
        }
        for (ParkingSpotStatus status : List.of(ParkingSpotStatus.ACTIVE, ParkingSpotStatus.EXPIRED)) {
            withdraw(spot(owner, status, Instant.now().minusSeconds(1)), owner)
                    .andExpect(status().isConflict())
                    .andExpect(jsonPath("$.code").value("SPOT_EXPIRED"));
        }
        perform(get("/api/v1/parking/my-spots/{id}", taken), owner)
                .andExpect(jsonPath("$.status").value("FILLED"))
                .andExpect(jsonPath("$.endReason").value(nullValue()));
    }

    @Test
    void anotherUsersSpotAnswersExactlyLikeAnUnknownOne() throws Exception {
        UUID spotId = spot(UUID.randomUUID(), ParkingSpotStatus.ACTIVE, Instant.now().plus(Duration.ofMinutes(10)));
        String unknown = withdraw(UUID.randomUUID(), UUID.randomUUID())
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"))
                .andReturn().getResponse().getContentAsString();

        withdraw(spotId, UUID.randomUUID())
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"))
                .andExpect(jsonPath("$.message").value((Object) JsonPath.read(unknown, "$.message")));
        perform(post("/api/v1/parking/spots/{id}/withdraw", spotId).header("X-User-Roles", "MODERATOR"),
                UUID.randomUUID())
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
        perform(get("/api/v1/parking/spots/{id}", spotId), UUID.randomUUID()).andExpect(status().isOk());

        mockMvc.perform(post("/api/v1/parking/spots/{id}/withdraw", spotId).header("X-Gateway-Auth", GATEWAY_SECRET))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    private UUID spot(UUID owner, ParkingSpotStatus status, Instant expiresAt) {
        Instant shared = Instant.now().minusSeconds(60);
        Instant published = status.isPendingModeration() || status == ParkingSpotStatus.REVIEW_FAILED ? null : shared;
        return spots.save(new ParkingSpot(UUID.randomUUID(), owner, UUID.randomUUID(),
                41.0082, 28.9784, null, null, false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL, Set.of(), status, 1.0, 0, 0, expiresAt, shared, shared, null, published,
                shared.plus(Duration.ofHours(24)), 0, published, null, null)).id();
    }

    private ResultActions withdraw(UUID spotId, UUID user) throws Exception {
        return perform(post("/api/v1/parking/spots/{id}/withdraw", spotId), user);
    }

    private ResultActions perform(MockHttpServletRequestBuilder request, UUID user) throws Exception {
        return mockMvc.perform(request.header("X-Gateway-Auth", GATEWAY_SECRET).header("X-User-Id", user));
    }
}
