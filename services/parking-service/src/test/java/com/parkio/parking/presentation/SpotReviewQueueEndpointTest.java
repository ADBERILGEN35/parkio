package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasKey;
import static org.hamcrest.Matchers.nullValue;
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
 * oldest first, with their submission time and publishable deadline and without owner ids,
 * marking the spots the reading moderator submitted; a moderator can open the photo of a spot in
 * review, which stays hidden from everyone else; and moderation-service can ask, on
 * {@code /internal/parking/spots/{spotId}/submitter-check}, whether a user submitted a spot.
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
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class), any()))
                .thenAnswer(invocation -> new MediaAccessPort.MediaAccessGrant(
                        invocation.getArgument(0),
                        "https://minio.local/signed/" + invocation.getArgument(0) + "?sig=test",
                        Instant.now().plus(Duration.ofMinutes(5)), MediaAccessPort.Variant.ORIGINAL));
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
                .andExpect(jsonPath("$[0].submittedByYou").value(false))
                .andReturn();

        String body = result.getResponse().getContentAsString();
        assertThat(body).doesNotContain(owner.toString(), "ownerUserId", "confidenceScore", published);
        Instant createdAt = Instant.parse(JsonPath.read(body, "$[0].createdAt"));
        Instant publishableUntil = Instant.parse(JsonPath.read(body, "$[0].publishableUntil"));
        assertThat(createdAt).isEqualTo(olderCreatedAt);
        assertThat(Duration.between(createdAt, publishableUntil)).isEqualTo(Duration.ofMinutes(30));
    }

    @Test
    void queueSaysWithTheServerClockWhetherAnApprovalStillPublishesAndForHowManySeconds() throws Exception {
        // The browser's clock may be wrong: the queue answer carries the server's view of the deadline.
        String nearTheAge = createSpot(UUID.randomUUID(), "WARNING");
        String older = createSpot(UUID.randomUUID(), "WARNING");
        Instant before = Instant.now();
        submittedAt(nearTheAge, before.minus(Duration.ofMinutes(30)).plusSeconds(20));
        submittedAt(older, before.minus(Duration.ofMinutes(12)));

        String body = mockMvc.perform(moderator(get("/api/v1/parking/review-queue")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value(nearTheAge))
                .andExpect(jsonPath("$[0].approvalTooLate").value(false))
                .andExpect(jsonPath("$[1].id").value(older))
                .andExpect(jsonPath("$[1].approvalTooLate").value(false))
                .andReturn().getResponse().getContentAsString();
        Instant after = Instant.now();

        Number nearTheAgeLeft = JsonPath.read(body, "$[0].reviewSecondsLeft");
        Number olderLeft = JsonPath.read(body, "$[1].reviewSecondsLeft");
        assertThat(nearTheAgeLeft).isInstanceOf(Integer.class);
        long elapsed = Duration.between(before, after).toSeconds() + 1;
        assertThat(nearTheAgeLeft.longValue()).isBetween(20 - elapsed, 20L);
        assertThat(olderLeft.longValue()).isBetween(18 * 60 - elapsed, 18 * 60L);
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

    @Test
    void staffOpenThePhotoOfARejectedSpotThatOthersCannotSee() throws Exception {
        String rejected = createSpot(UUID.randomUUID(), "FAILED");

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", rejected),
                        UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", rejected),
                        UUID.randomUUID()).header("X-User-Roles", "USER,ADMIN"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spotId").value(rejected))
                .andExpect(jsonPath("$.accessUrl").isNotEmpty());
    }

    @Test
    void onlyAModeratorWhoDoesNotOwnTheSpotIsToldWhoRejectedIt() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID rejecter = UUID.randomUUID();
        String spot = createSpot(owner, "WARNING");
        parking.rejectSpotByModerator(
                UUID.fromString(spot), UUID.randomUUID(), Instant.now().plusSeconds(1), rejecter, null);

        // The key stays in the body with a null value: both clients require it to be present.
        for (String ownerView : List.of("/api/v1/parking/spots/{id}", "/api/v1/parking/my-spots/{id}")) {
            mockMvc.perform(authenticated(get(ownerView, spot), owner).header("X-User-Roles", "USER,MODERATOR"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.rejection.source").value("MODERATOR"))
                    .andExpect(jsonPath("$.rejection", hasKey("rejectedBy")))
                    .andExpect(jsonPath("$.rejection.rejectedBy").value(nullValue()));
        }
        mockMvc.perform(authenticated(get("/api/v1/parking/my-spots"), owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].rejection", hasKey("rejectedBy")))
                .andExpect(jsonPath("$[0].rejection.rejectedBy").value(nullValue()));
        // Nobody else without a staff role can open a rejected spot at all.
        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{id}", spot), UUID.randomUUID()))
                .andExpect(status().isNotFound());
        mockMvc.perform(moderator(get("/api/v1/parking/spots/{id}", spot)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rejection.rejectedBy").value(rejecter.toString()));
    }

    @Test
    void queueMarksTheSpotTheReadingModeratorSubmittedWithoutNamingAnyOwner() throws Exception {
        // #808: a moderator may not decide on their own spot, so the queue tells them which it is.
        UUID moderatorId = UUID.randomUUID();
        String own = createSpot(moderatorId, "WARNING");
        submittedAt(own, Instant.now().minus(Duration.ofMinutes(3)));

        MvcResult result = mockMvc.perform(authenticated(get("/api/v1/parking/review-queue"), moderatorId)
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value(own))
                .andExpect(jsonPath("$[0].submittedByYou").value(true))
                .andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain(moderatorId.toString());

        mockMvc.perform(moderator(get("/api/v1/parking/review-queue")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].submittedByYou").value(false));
    }

    @Test
    void internalSubmitterCheckAnswersYesOrNoAndNeverNamesTheOwner() throws Exception {
        UUID owner = UUID.randomUUID();
        String spot = createSpot(owner, "WARNING");

        mockMvc.perform(authenticated(get("/internal/parking/spots/{spotId}/submitter-check", spot), owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spotId").value(spot))
                .andExpect(jsonPath("$.submittedByUser").value(true));
        MvcResult other = mockMvc.perform(authenticated(
                        get("/internal/parking/spots/{spotId}/submitter-check", spot), UUID.randomUUID()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.submittedByUser").value(false))
                .andReturn();
        assertThat(other.getResponse().getContentAsString()).doesNotContain(owner.toString());
    }

    @Test
    void internalSubmitterCheckRefusesUnknownSpotsMissingUsersAndCallersWithoutTheSecret() throws Exception {
        String spot = createSpot(UUID.randomUUID(), "WARNING");

        mockMvc.perform(authenticated(get("/internal/parking/spots/{spotId}/submitter-check", UUID.randomUUID()),
                        UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
        mockMvc.perform(get("/internal/parking/spots/{spotId}/submitter-check", spot)
                        .header("X-Gateway-Auth", GATEWAY_SECRET))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
        mockMvc.perform(get("/internal/parking/spots/{spotId}/submitter-check", spot)
                        .header("X-User-Id", UUID.randomUUID()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("GATEWAY_AUTH_REQUIRED"));
    }

    @Test
    void internalMediaUsageAnswersWhichPhotosASpotUsesAndNeedsTheSecret() throws Exception {
        String spot = createSpot(UUID.randomUUID(), "PASSED");
        String mediaId = JsonPath.read(mockMvc.perform(moderator(get("/api/v1/parking/spots/{id}", spot)))
                .andReturn().getResponse().getContentAsString(), "$.mediaId");
        UUID unused = UUID.randomUUID();

        mockMvc.perform(post("/internal/parking/media-usage")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("mediaIds", List.of(mediaId, unused)))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.inUse.length()").value(1))
                .andExpect(jsonPath("$.inUse[0]").value(mediaId));
        mockMvc.perform(post("/internal/parking/media-usage")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("mediaIds",
                                java.util.stream.Stream.generate(UUID::randomUUID).limit(201).toList()))))
                .andExpect(status().isBadRequest());
        mockMvc.perform(post("/internal/parking/media-usage")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("mediaIds", List.of(unused)))))
                .andExpect(status().isUnauthorized());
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
