package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.jayway.jsonpath.JsonPath;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.port.MediaAccessPort;
import com.parkio.parking.application.port.MediaReadinessPort;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * HTTP-contract tests for the moderation review queue (#808):
 * {@code GET /api/v1/parking/review-queue} lists the spots in review for moderators only,
 * oldest first, with their submission time and publishable deadline and without owner ids;
 * and a moderator can open the photo of a spot in review, which stays hidden from everyone else.
 */
@SpringBootTest
@AutoConfigureMockMvc
class SpotReviewQueueEndpointTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ParkingApplicationService parking;

    @MockitoBean
    private MediaAccessPort mediaAccess;

    @MockitoBean
    private MediaReadinessPort mediaReadiness;

    @BeforeEach
    void setUp() {
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM parking_spot_verifications");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_sessions");
        jdbc.update("DELETE FROM parking_spots");
        reset(mediaAccess, mediaReadiness);
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class)))
                .thenAnswer(invocation -> new MediaAccessPort.MediaAccessGrant(
                        invocation.getArgument(0),
                        "https://minio.local/signed/" + invocation.getArgument(0) + "?sig=test",
                        Instant.now().plus(Duration.ofMinutes(5))));
    }

    @Test
    void moderatorListsSpotsInReviewOldestFirstWithTheirAgeAndNoOwnerIds() throws Exception {
        UUID owner = UUID.randomUUID();
        String newer = createSpot(owner, "WARNING");
        String older = createSpot(owner, "WARNING");
        String published = createSpot(owner, "PASSED");
        Instant olderCreatedAt = Instant.now().minus(Duration.ofMinutes(12)).truncatedTo(ChronoUnit.MILLIS);
        submittedAt(older, olderCreatedAt);
        submittedAt(newer, Instant.now().minus(Duration.ofMinutes(4)));

        MvcResult result = mockMvc.perform(moderator(get("/api/v1/parking/review-queue")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value(older))
                .andExpect(jsonPath("$[1].id").value(newer))
                .andExpect(jsonPath("$[0].status").value("PENDING_REVIEW"))
                .andExpect(jsonPath("$[0].mediaId").isNotEmpty())
                .andReturn();

        String body = result.getResponse().getContentAsString();
        assertThat(body).doesNotContain(owner.toString(), "ownerUserId", "confidenceScore", published);
        Instant createdAt = Instant.parse(JsonPath.read(body, "$[0].createdAt"));
        Instant publishableUntil = Instant.parse(JsonPath.read(body, "$[0].publishableUntil"));
        assertThat(createdAt).isEqualTo(olderCreatedAt);
        assertThat(Duration.between(createdAt, publishableUntil)).isEqualTo(Duration.ofMinutes(30));
    }

    @Test
    void reviewQueueIsForbiddenWithoutAModeratorRole() throws Exception {
        createSpot(UUID.randomUUID(), "WARNING");

        mockMvc.perform(authenticated(get("/api/v1/parking/review-queue"), UUID.randomUUID())
                        .header("X-User-Roles", "USER"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
        mockMvc.perform(authenticated(get("/api/v1/parking/review-queue"), UUID.randomUUID()))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"));
    }

    @Test
    void reviewQueueRequiresUserId() throws Exception {
        mockMvc.perform(get("/api/v1/parking/review-queue")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .header("X-User-Roles", "ADMIN"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    @Test
    void moderatorOpensThePhotoOfASpotInReviewThatOthersCannotSee() throws Exception {
        String inReview = createSpot(UUID.randomUUID(), "WARNING");

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", inReview),
                        UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
        mockMvc.perform(moderator(get("/api/v1/parking/spots/{spotId}/media-access-url", inReview)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spotId").value(inReview))
                .andExpect(jsonPath("$.accessUrl").isNotEmpty());
    }

    /** Creates a spot as {@code owner} and applies the given AI verdict to it. */
    private String createSpot(UUID owner, String aiVerdict) throws Exception {
        MvcResult result = mockMvc.perform(authenticated(post("/api/v1/parking/spots"), owner)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "mediaId", UUID.randomUUID(),
                                "latitude", 41.0082,
                                "longitude", 28.9784,
                                "description", "spot waiting for review",
                                "manualLocationEdited", false,
                                "suitableVehicleTypes", new String[]{"SEDAN"},
                                "parkingContext", "STREET_PARKING",
                                "legalStatus", "LEGAL",
                                "violationReasons", new String[0]))))
                .andExpect(status().isCreated())
                .andReturn();
        String spotId = JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        parking.applyAiValidationResult(UUID.fromString(spotId), aiVerdict, List.of(),
                UUID.randomUUID(), Instant.now());
        return spotId;
    }

    private void submittedAt(String spotId, Instant createdAt) {
        jdbc.update("UPDATE parking_spots SET created_at = ? WHERE id = ?",
                OffsetDateTime.ofInstant(createdAt, ZoneOffset.UTC), UUID.fromString(spotId));
    }

    private MockHttpServletRequestBuilder moderator(MockHttpServletRequestBuilder request) {
        return authenticated(request, UUID.randomUUID()).header("X-User-Roles", "MODERATOR");
    }

    private MockHttpServletRequestBuilder authenticated(MockHttpServletRequestBuilder request, UUID userId) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", userId);
    }
}
