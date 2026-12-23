package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.infrastructure.idempotency.RequestFingerprint;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
class ParkingIdempotencyTest {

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

    // Spot creation verifies media readiness; mocked (no media-service in this test) so
    // ensureMediaReady is a no-op (media treated as READY).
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
    }

    @Test
    void missingKeyIsRejectedForCreateClaimAndVerify() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID spotId = UUID.randomUUID();
        String traceId = UUID.randomUUID().toString();

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("X-Correlation-Id", traceId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(UUID.randomUUID(), "first")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_REQUIRED"))
                .andExpect(jsonPath("$.traceId").value(traceId));

        mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/claim", spotId), userId))
                .andExpect(status().isBadRequest())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_REQUIRED"));

        mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/verify", spotId), userId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"result\":\"AVAILABLE\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_REQUIRED"));
    }

    @Test
    void errorWithoutCorrelationHeaderGetsGeneratedTraceId() throws Exception {
        MvcResult result = mockMvc.perform(authenticated(post("/api/v1/parking/spots"), UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(UUID.randomUUID(), "generated-trace")))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.traceId").isNotEmpty())
                .andReturn();

        String traceId = com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.traceId");
        assertThat(UUID.fromString(traceId)).isNotNull();
        assertThat(result.getResponse().getHeader("X-Correlation-Id")).isEqualTo(traceId);
    }

    @Test
    void createRetryReturnsSameSpotWithoutDuplicateRowsOrEvents() throws Exception {
        UUID userId = UUID.randomUUID();
        String key = UUID.randomUUID().toString();
        String body = createBody(UUID.randomUUID(), "retry-safe");

        MvcResult first = create(userId, key, body);
        String spotId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(spotId));

        assertThat(count("parking_spots")).isEqualTo(1);
        assertThat(count("parking_spot_status_history")).isEqualTo(1);
        assertThat(count("outbox_events")).isEqualTo(1);
    }

    /** PC-8: input no client of ours sends is refused as the sender's mistake, not reported as a defect here. */
    @Test
    void malformedCreateRequestsAreRefusedAndStoreNothing() throws Exception {
        String body = createBody(UUID.randomUUID(), "fine");
        for (String malformed : List.of(
                body.replace("[\"SEDAN\"]", "[null]"),
                body.replace("[\"SEDAN\"]", "[\"SEDAN\",null]"),
                body.replace("\"violationReasons\":[]", "\"violationReasons\":[null]"),
                body.replace("\"fine\"", "\"a\\u0000b\""),
                body.replace("\"fine\"", "\"fine\",\"addressText\":\"a\\u0000b\""))) {
            assertThat(malformed).isNotEqualTo(body);
            mockMvc.perform(authenticated(post("/api/v1/parking/spots"), UUID.randomUUID())
                            .header("Idempotency-Key", UUID.randomUUID().toString())
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(malformed))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("VALIDATION_FAILED"));
        }
        assertThat(count("parking_spots")).isZero();
        assertThat(count("idempotency_records")).isZero();
        // A line break and letters outside ASCII are ordinary text.
        create(UUID.randomUUID(), UUID.randomUUID().toString(), createBody(UUID.randomUUID(), "Çınar\nsokağı 🅿"));
    }

    @Test
    void aBodyThatIsNotJsonIsAnUnsupportedMediaType() throws Exception {
        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), UUID.randomUUID())
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.TEXT_PLAIN)
                        .content("hello"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value("MALFORMED_REQUEST"));
    }

    /** One photo makes one spot; only the request that made the spot gets it back, by its key. */
    @Test
    void createFromAUsedPhotoIsRefusedAndTheFirstRequestIsStillReplayed() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        String firstKey = UUID.randomUUID().toString();
        String firstBody = createBody(mediaId, "first");
        MvcResult first = create(userId, firstKey, firstBody);
        String spotId = com.jayway.jsonpath.JsonPath.read(
                first.getResponse().getContentAsString(), "$.id");

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(mediaId, "second")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MEDIA_ALREADY_USED"));
        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", firstKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(firstBody))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(spotId));

        assertThat(count("parking_spots")).isEqualTo(1);
        assertThat(count("parking_spot_status_history")).isEqualTo(1);
        assertThat(count("outbox_events")).isEqualTo(1);
        // Neither the refusal nor the replay waited for media-service.
        org.mockito.Mockito.verify(mediaReadiness).ensureMediaReady(mediaId, userId);
    }

    /** A spot whose review failed leaves its photo free: the owner is invited to share again. */
    @Test
    void photoOfASpotWhoseReviewFailedMakesANewSpot() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        create(userId, UUID.randomUUID().toString(), createBody(mediaId, "first"));
        jdbc.update("UPDATE parking_spots SET status = 'REVIEW_FAILED'");

        create(userId, UUID.randomUUID().toString(), createBody(mediaId, "again"));

        assertThat(jdbc.queryForList("SELECT status FROM parking_spots", String.class))
                .containsExactlyInAnyOrder("REVIEW_FAILED", "PENDING_VALIDATION");
        // A new spot is made, so media-service is asked about the photo again.
        org.mockito.Mockito.verify(mediaReadiness, org.mockito.Mockito.times(2)).ensureMediaReady(mediaId, userId);
        // The new spot uses the photo up like any other.
        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(mediaId, "third")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("MEDIA_ALREADY_USED"));
    }

    /** A stored answer does not depend on media-service, which may no longer vouch for the photo. */
    @Test
    void replayIsAnsweredFromItsRecordWithoutAskingMediaService() throws Exception {
        UUID userId = UUID.randomUUID();
        String key = UUID.randomUUID().toString();
        String body = createBody(UUID.randomUUID(), "stored");
        MvcResult first = create(userId, key, body);
        String spotId = com.jayway.jsonpath.JsonPath.read(first.getResponse().getContentAsString(), "$.id");
        jdbc.update("UPDATE parking_spots SET status = 'REVIEW_FAILED'");
        mediaServiceIsDown();

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(spotId));
    }

    /** The key's own conflict is reported, not what media-service says about the other photo. */
    @Test
    void usedKeyWithAnotherPhotoIsAKeyConflictWithoutAskingMediaService() throws Exception {
        UUID userId = UUID.randomUUID();
        String key = UUID.randomUUID().toString();
        create(userId, key, createBody(UUID.randomUUID(), "first"));
        mediaServiceIsDown();

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(UUID.randomUUID(), "other photo")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_CONFLICT"));
    }

    private void mediaServiceIsDown() {
        doThrow(new ParkingException(ParkingErrorCode.MEDIA_ACCESS_UNAVAILABLE))
                .when(mediaReadiness).ensureMediaReady(any(), any());
    }

    /** The JSON mapper reads the string "NaN" as a number. */
    @Test
    void createWithACoordinateThatIsNotANumberIsRefused() throws Exception {
        String body = createBody(UUID.randomUUID(), "nowhere").replace("41.0082", "\"NaN\"");

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), UUID.randomUUID())
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));

        assertThat(count("parking_spots")).isZero();
    }

    /** Without a limit the list is the whole history, which is what the released apps ask for. */
    @Test
    void mySpotsWithALimitReturnsTheNewestAndWithoutOneTheWholeList() throws Exception {
        UUID owner = UUID.randomUUID();
        for (int i = 0; i < 3; i++) {
            create(owner, UUID.randomUUID().toString(), createBody(UUID.randomUUID(), "spot " + i));
        }

        List<String> all = mySpotIds(owner, "");
        assertThat(all).hasSize(3);
        assertThat(mySpotIds(owner, "?limit=2")).containsExactlyElementsOf(all.subList(0, 2));
        assertThat(mySpotIds(owner, "?limit=200")).containsExactlyElementsOf(all);
        for (String outOfRange : List.of("0", "201", "-1")) {
            mockMvc.perform(authenticated(get("/api/v1/parking/my-spots?limit=" + outOfRange), owner))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        }
    }

    private List<String> mySpotIds(UUID owner, String query) throws Exception {
        return com.jayway.jsonpath.JsonPath.read(
                mockMvc.perform(authenticated(get("/api/v1/parking/my-spots" + query), owner))
                        .andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString(),
                "$[*].id");
    }

    @Test
    void claimRetryDoesNotDuplicateStatusHistoryOrEvent() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        UUID spotId = createdSpotId(owner);
        String key = UUID.randomUUID().toString();

        claim(claimer, spotId, key).andExpect(status().isOk());
        claim(claimer, spotId, key)
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.status").value("FILLED"));

        assertThat(countWhere("parking_spot_status_history", "reason = 'CLAIMED'")).isEqualTo(1);
        assertThat(countWhere("outbox_events", "event_type = 'ParkingSpotClaimed'")).isEqualTo(1);
        assertThat(jdbc.queryForObject(
                """
                SELECT count(*) FROM parking_sessions
                WHERE user_id = ? AND status = 'ACTIVE' AND parking_source = 'COMMUNITY'
                """,
                Integer.class,
                claimer))
                .isEqualTo(1);
    }

    @Test
    void verifyRetryDoesNotDuplicateVerificationOrEvent() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID verifier = UUID.randomUUID();
        UUID spotId = createdSpotId(owner);
        String key = UUID.randomUUID().toString();

        verify(verifier, spotId, key, "AVAILABLE").andExpect(status().isOk());
        verify(verifier, spotId, key, "AVAILABLE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("VERIFIED"));

        assertThat(count("parking_spot_verifications")).isEqualTo(1);
        assertThat(countWhere("parking_spot_status_history", "reason = 'VERIFICATION_AVAILABLE'"))
                .isEqualTo(1);
        assertThat(countWhere("outbox_events", "event_type = 'ParkingSpotVerified'")).isEqualTo(1);
    }

    /**
     * PC-7: the web repeats a verification with its key after the service restarted. The fingerprint may
     * not depend on the process, or the repeat is refused as another request under the same key.
     */
    @Test
    void theFingerprintOfAVerificationIsTheSameInEveryProcess() throws Exception {
        UUID spotId = createdSpotId(UUID.randomUUID());
        String key = UUID.randomUUID().toString();

        verify(UUID.randomUUID(), spotId, key, "AVAILABLE").andExpect(status().isOk());

        assertThat(jdbc.queryForObject("SELECT request_fingerprint FROM idempotency_records WHERE idempotency_key = ?",
                String.class, key))
                .isEqualTo(RequestFingerprint.sha256(
                        "{\"path\":\"/api/v1/parking/spots/" + spotId + "/verify\",\"result\":\"AVAILABLE\"}"));
    }

    @Test
    void wrongVehicleSizeVerificationIsRecordedAndAnswersOk() throws Exception {
        UUID spotId = createdSpotId(UUID.randomUUID());

        verify(UUID.randomUUID(), spotId, UUID.randomUUID().toString(), "WRONG_VEHICLE_SIZE")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(spotId.toString()))
                .andExpect(jsonPath("$.status").value("ACTIVE"));

        assertThat(jdbc.queryForList(
                "SELECT result FROM parking_spot_verifications WHERE spot_id = ?", String.class, spotId))
                .containsExactly("WRONG_VEHICLE_SIZE");
        assertThat(jdbc.queryForObject(
                "SELECT confidence_score FROM parking_spots WHERE id = ?", Double.class, spotId))
                .isEqualTo(0.6);
        UUID verificationId = jdbc.queryForObject(
                "SELECT id FROM parking_spot_verifications WHERE spot_id = ?", UUID.class, spotId);
        assertThat(jdbc.queryForList(
                "SELECT trigger_type FROM outcome_evaluation_triggers WHERE trigger_reference = ?",
                String.class, verificationId))
                .containsExactly("NEGATIVE_VERIFICATION");
    }

    @Test
    void sameKeyWithDifferentBodyOrPathReturnsConflict() throws Exception {
        UUID userId = UUID.randomUUID();
        String bodyKey = UUID.randomUUID().toString();

        create(userId, bodyKey, createBody(UUID.randomUUID(), "first"));
        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", bodyKey)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(UUID.randomUUID(), "different")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_CONFLICT"));

        UUID owner = UUID.randomUUID();
        UUID spotId = createdSpotId(owner);
        UUID actor = UUID.randomUUID();
        String pathKey = UUID.randomUUID().toString();
        verify(actor, spotId, pathKey, "AVAILABLE").andExpect(status().isOk());
        claim(actor, spotId, pathKey)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_CONFLICT"));
    }

    private MvcResult create(UUID userId, String key, String body) throws Exception {
        return mockMvc.perform(authenticated(post("/api/v1/parking/spots"), userId)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn();
    }

    private UUID createdSpotId(UUID owner) throws Exception {
        MvcResult result = create(
                owner, UUID.randomUUID().toString(), createBody(UUID.randomUUID(), "setup"));
        UUID spotId = UUID.fromString(com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.id"));
        parking.applyAiValidationResult(spotId, "PASSED", List.of(), UUID.randomUUID(), java.time.Instant.now());
        return spotId;
    }

    private org.springframework.test.web.servlet.ResultActions claim(
            UUID userId, UUID spotId, String key) throws Exception {
        return mockMvc.perform(authenticated(
                        post("/api/v1/parking/spots/{spotId}/claim", spotId), userId)
                .header("Idempotency-Key", key));
    }

    private org.springframework.test.web.servlet.ResultActions verify(
            UUID userId, UUID spotId, String key, String result) throws Exception {
        return mockMvc.perform(authenticated(
                        post("/api/v1/parking/spots/{spotId}/verify", spotId), userId)
                .header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"result\":\"" + result + "\"}"));
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder authenticated(
            org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request,
            UUID userId) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", userId);
    }

    private String createBody(UUID mediaId, String description) throws Exception {
        return objectMapper.writeValueAsString(Map.of(
                "mediaId", mediaId,
                "latitude", 41.0082,
                "longitude", 28.9784,
                "description", description,
                "manualLocationEdited", false,
                "suitableVehicleTypes", new String[]{"SEDAN"},
                "parkingContext", "STREET_PARKING",
                "legalStatus", "LEGAL",
                "violationReasons", new String[0]));
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Long.class);
    }

    private long countWhere(String table, String condition) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM " + table + " WHERE " + condition, Long.class);
    }
}
